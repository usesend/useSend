import { db } from "~/server/db";
import { logger } from "~/server/logger/log";
import { getRedis, redisKey } from "~/server/redis";

/** Wrong codes allowed per address before its outstanding codes are revoked. */
export const MAX_EMAIL_SIGNIN_FAILURES = 5;
/** Matches the EmailProvider code lifetime (NextAuth default maxAge, 24h). */
export const EMAIL_SIGNIN_ATTEMPT_WINDOW_SECONDS = 24 * 60 * 60;

/**
 * Mirrors NextAuth's default email `normalizeIdentifier` (next-auth 4.24
 * core/routes/signin.js) so we key on the identifier it stores. Returns null
 * for addresses NextAuth would reject.
 */
export function toNextAuthIdentifier(email: string) {
  const trimmed = email.normalize("NFKC").trim();
  if ((trimmed.match(/@/g) ?? []).length !== 1) return null;
  if (trimmed.includes('"')) return null;
  const [local, rawDomain] = trimmed.toLowerCase().split("@");
  if (!local || !rawDomain) return null;
  const domain = rawDomain.split(",")[0];
  if (!domain || !domain.includes(".")) return null;
  return `${local}@${domain}`;
}

/** Normalized address used for the attempt counter. */
export function normalizeSignInEmail(email: string) {
  return (
    toNextAuthIdentifier(email) ?? email.normalize("NFKC").trim().toLowerCase()
  );
}

// INCR and set the window TTL in one step, so a key can never be left without
// an expiry (also repairs a key that somehow has none).
const INCR_WITH_TTL_SCRIPT = `
local count = redis.call("INCR", KEYS[1])
if redis.call("TTL", KEYS[1]) < 0 then
  redis.call("EXPIRE", KEYS[1], ARGV[1])
end
return count
`;

async function incrementAttempts(key: string) {
  const count = await getRedis().eval(
    INCR_WITH_TTL_SCRIPT,
    1,
    key,
    EMAIL_SIGNIN_ATTEMPT_WINDOW_SECONDS,
  );
  return Number(count);
}

function attemptsKey(email: string) {
  return redisKey(`auth-email-attempts:${email}`);
}

/**
 * Where NextAuth sends the user: the Location header, or the `{ url }` body it
 * returns instead when the request was made with `json=true`.
 */
async function getResultUrl(response: Response) {
  let target = response.headers.get("location");
  if (
    !target &&
    response.headers.get("content-type")?.includes("application/json")
  ) {
    try {
      const body = await response.clone().json();
      if (typeof body?.url === "string") target = body.url;
    } catch {
      // not a NextAuth result body
    }
  }
  if (!target) return null;
  try {
    return new URL(target, "http://localhost");
  } catch {
    return null;
  }
}

/** NextAuth sends a wrong or expired code to `<auth url>/error?error=Verification`. */
export async function isEmailVerificationFailure(response: Response) {
  const url = await getResultUrl(response);
  return (
    !!url &&
    url.pathname.endsWith("/error") &&
    url.searchParams.get("error") === "Verification"
  );
}

async function isEmailSignInSuccess(response: Response) {
  const url = await getResultUrl(response);
  return !!url && !url.pathname.endsWith("/error");
}

function verificationErrorRedirect(req: Request) {
  const { pathname } = new URL(req.url);
  const callbackIndex = pathname.indexOf("/callback/");
  const authBasePath =
    callbackIndex >= 0 ? pathname.slice(0, callbackIndex) : "/api/auth";
  return new Response(null, {
    status: 302,
    headers: { Location: `${authBasePath}/error?error=Verification` },
  });
}

/** True for `/api/auth/callback/email` (GET or POST), using NextAuth's route params. */
export function isEmailCallbackRoute(nextauth: string[] | undefined) {
  return nextauth?.[0] === "callback" && nextauth?.[1] === "email";
}

/** True for `POST /api/auth/signin/email`, which issues a new code. */
export function isEmailSignInRoute(nextauth: string[] | undefined) {
  return nextauth?.[0] === "signin" && nextauth?.[1] === "email";
}

/**
 * Wraps the email callback (`GET`/`POST /api/auth/callback/email`). Every
 * attempt is counted per address before NextAuth runs, so concurrent requests
 * and any response mode (redirect or `json=true`) can't exceed the limit.
 * When the limit is reached the address's outstanding codes are deleted and
 * further attempts are rejected until a new code is requested or the window
 * expires. A successful sign-in resets the counter.
 */
export async function handleEmailSignInCallback(
  req: Request,
  handle: () => Promise<Response>,
): Promise<Response> {
  // NextAuth reads the query with Object.fromEntries, so the last value wins.
  const rawEmail = new URL(req.url).searchParams.getAll("email").at(-1);
  if (!rawEmail) {
    return verificationErrorRedirect(req);
  }

  const email = normalizeSignInEmail(rawEmail);
  const key = attemptsKey(email);

  let attempts: number;
  try {
    attempts = await incrementAttempts(key);
  } catch (error) {
    logger.error({ err: error }, "Email sign-in attempt limit failed");
    return handle();
  }

  if (attempts > MAX_EMAIL_SIGNIN_FAILURES) {
    logger.warn("Email sign-in attempt limit exceeded");
    return verificationErrorRedirect(req);
  }

  const response = await handle();

  try {
    if (await isEmailVerificationFailure(response)) {
      if (attempts >= MAX_EMAIL_SIGNIN_FAILURES) {
        await db.verificationToken.deleteMany({
          where: { identifier: email },
        });
      }
    } else if (await isEmailSignInSuccess(response)) {
      await getRedis().del(key);
    }
  } catch (error) {
    logger.error({ err: error }, "Email sign-in attempt tracking failed");
  }

  return response;
}

/**
 * Called before NextAuth issues a new code. Deletes the address's outstanding
 * codes so only the newest one is ever valid, and clears a lock so the new
 * code can be used.
 */
export async function prepareNewEmailSignInCode(rawEmail: string) {
  const identifier = toNextAuthIdentifier(rawEmail);
  if (!identifier) return; // NextAuth won't issue a code for it either

  try {
    await db.verificationToken.deleteMany({ where: { identifier } });
  } catch (error) {
    logger.error({ err: error }, "Email sign-in code cleanup failed");
  }

  const key = attemptsKey(identifier);
  try {
    const redis = getRedis();
    const attempts = Number(await redis.get(key));
    if (attempts >= MAX_EMAIL_SIGNIN_FAILURES) {
      await redis.del(key);
    }
  } catch (error) {
    logger.error({ err: error }, "Email sign-in attempt reset failed");
  }
}
