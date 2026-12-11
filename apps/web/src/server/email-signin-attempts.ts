import { db } from "~/server/db";
import { logger } from "~/server/logger/log";
import { getRedis, redisKey } from "~/server/redis";

/** Wrong codes allowed per address before its outstanding codes are revoked. */
export const MAX_EMAIL_SIGNIN_FAILURES = 5;
/** Matches the EmailProvider code lifetime (NextAuth default maxAge, 24h). */
export const EMAIL_SIGNIN_ATTEMPT_WINDOW_SECONDS = 24 * 60 * 60;

/** Same normalization NextAuth applies to the email identifier. */
export function normalizeSignInEmail(email: string) {
  return email.normalize("NFKC").trim().toLowerCase();
}

function attemptsKey(email: string) {
  return redisKey(`auth-email-attempts:${email}`);
}

function parseLocation(response: Response) {
  const location = response.headers.get("location");
  if (!location) return null;
  try {
    return new URL(location, "http://localhost");
  } catch {
    return null;
  }
}

/** NextAuth redirects a wrong or expired code to `<auth url>/error?error=Verification`. */
export function isEmailVerificationFailure(response: Response) {
  const url = parseLocation(response);
  return (
    !!url &&
    url.pathname.endsWith("/error") &&
    url.searchParams.get("error") === "Verification"
  );
}

function isEmailSignInSuccess(response: Response) {
  const url = parseLocation(response);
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
 * Wraps the email callback (`GET /api/auth/callback/email`). Every attempt is
 * counted per address up front so concurrent requests can't exceed the limit.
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
    const redis = getRedis();
    attempts = await redis.incr(key);
    if (attempts === 1) {
      await redis.expire(key, EMAIL_SIGNIN_ATTEMPT_WINDOW_SECONDS);
    }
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
    if (isEmailVerificationFailure(response)) {
      if (attempts >= MAX_EMAIL_SIGNIN_FAILURES) {
        await db.verificationToken.deleteMany({
          where: { identifier: email },
        });
      }
    } else if (isEmailSignInSuccess(response)) {
      await getRedis().del(key);
    }
  } catch (error) {
    logger.error({ err: error }, "Email sign-in attempt tracking failed");
  }

  return response;
}

/**
 * Called before a new code is requested. If the address is locked, make sure
 * its old codes are gone and clear the lock so the new code can be used.
 */
export async function clearEmailSignInLock(rawEmail: string) {
  const email = normalizeSignInEmail(rawEmail);
  const key = attemptsKey(email);
  try {
    const redis = getRedis();
    const attempts = Number(await redis.get(key));
    if (attempts >= MAX_EMAIL_SIGNIN_FAILURES) {
      await db.verificationToken.deleteMany({ where: { identifier: email } });
      await redis.del(key);
    }
  } catch (error) {
    logger.error({ err: error }, "Email sign-in attempt reset failed");
  }
}
