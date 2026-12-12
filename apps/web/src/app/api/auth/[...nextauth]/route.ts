import NextAuth from "next-auth";

import { authOptions } from "~/server/auth";
import { env } from "~/env";
import { getRedis, redisKey } from "~/server/redis";
import { logger } from "~/server/logger/log";
import {
  handleEmailSignInCallback,
  isEmailCallbackRoute,
  isEmailSignInRoute,
  prepareNewEmailSignInCode,
} from "~/server/email-signin-attempts";

const handler = NextAuth(authOptions);

async function getNextAuthParams(ctx: any): Promise<string[] | undefined> {
  return (await ctx?.params)?.nextauth;
}

async function getRequestEmail(req: Request): Promise<string | null> {
  try {
    const contentType = req.headers.get("content-type") ?? "";
    const clone = req.clone();
    if (contentType.includes("application/json")) {
      const body = await clone.json();
      return typeof body?.email === "string" ? body.email : null;
    }
    if (contentType.includes("application/x-www-form-urlencoded")) {
      // NextAuth reads the form with Object.fromEntries, so the last value wins.
      return (
        new URLSearchParams(await clone.text()).getAll("email").at(-1) ?? null
      );
    }
  } catch {
    // fall through
  }
  return null;
}

export async function GET(req: Request, ctx: any) {
  if (isEmailCallbackRoute(await getNextAuthParams(ctx))) {
    return handleEmailSignInCallback(req, () => handler(req, ctx));
  }
  return handler(req, ctx);
}

function getClientIp(req: Request): string | null {
  const h = req.headers;
  const direct =
    h.get("x-forwarded-for") ??
    h.get("x-real-ip") ??
    h.get("cf-connecting-ip") ??
    h.get("x-client-ip") ??
    h.get("true-client-ip") ??
    h.get("fastly-client-ip") ??
    h.get("x-cluster-client-ip") ??
    null;

  let ip = direct?.split(",")[0]?.trim() ?? "";

  if (!ip) {
    const fwd = h.get("forwarded");
    if (fwd) {
      const first = fwd.split(",")[0];
      const match = first?.match(/for=([^;]+)/i);
      if (match && match[1]) {
        const raw = match[1].trim().replace(/^"|"$/g, "");
        if (raw.startsWith("[")) {
          const end = raw.indexOf("]");
          ip = end !== -1 ? raw.slice(1, end) : raw;
        } else {
          const parts = raw.split(":");
          if (parts.length > 0 && parts[0]) {
            ip =
              parts.length === 2 && /^\d+(?:\.\d+){3}$/.test(parts[0])
                ? parts[0]
                : raw;
          }
        }
      }
    }
  }

  return ip || null;
}

/** Per-IP limit on new code requests. Returns a 429 response when exceeded. */
async function limitEmailSignInByIp(req: Request): Promise<Response | null> {
  try {
    const ip = getClientIp(req);
    if (!ip) {
      logger.warn("Auth email rate limit skipped: missing client IP");
      return null;
    }
    const redis = getRedis();
    const key = redisKey(`auth-rl:${ip}`);
    const ttl = 60;
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, ttl);
    if (count > env.AUTH_EMAIL_RATE_LIMIT) {
      logger.warn({ ip }, "Auth email rate limit exceeded");
      return Response.json(
        {
          error: {
            code: "RATE_LIMITED",
            message: "Too many requests",
          },
        },
        { status: 429 }
      );
    }
  } catch (error) {
    logger.error({ err: error }, "Auth email rate limit failed");
  }
  return null;
}

export async function POST(req: Request, ctx: any) {
  if (env.AUTH_EMAIL_RATE_LIMIT > 0) {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/signin/email")) {
      const limited = await limitEmailSignInByIp(req);
      if (limited) return limited;
    }
  }

  const nextauth = await getNextAuthParams(ctx);
  if (isEmailCallbackRoute(nextauth)) {
    return handleEmailSignInCallback(req, () => handler(req, ctx));
  }
  if (isEmailSignInRoute(nextauth)) {
    const email = await getRequestEmail(req);
    if (email) await prepareNewEmailSignInCode(email);
  }
  return handler(req, ctx);
}
