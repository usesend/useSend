import NextAuth from "next-auth";

import { authOptions } from "~/server/auth";
import { env } from "~/env";
import { redisKey } from "~/server/redis";
import { logger } from "~/server/logger/log";
import { getClientIp } from "~/server/utils/client-ip";
import {
  handleEmailSignInCallback,
  incrementSignInCounter,
  isEmailCallbackRoute,
  isEmailSignInRoute,
} from "~/server/email-signin-attempts";

const handler = NextAuth(authOptions);

async function getNextAuthParams(ctx: any): Promise<string[] | undefined> {
  return (await ctx?.params)?.nextauth;
}

export async function GET(req: Request, ctx: any) {
  if (isEmailCallbackRoute(await getNextAuthParams(ctx))) {
    return handleEmailSignInCallback(req, () => handler(req, ctx));
  }
  return handler(req, ctx);
}

/** Per-IP limit on new code requests. Returns a 429 response when exceeded. */
async function limitEmailSignInByIp(req: Request): Promise<Response | null> {
  try {
    const ip = getClientIp(req);
    if (!ip) {
      logger.warn("Auth email rate limit skipped: missing client IP");
      return null;
    }
    const count = await incrementSignInCounter(redisKey(`auth-rl:${ip}`), 60);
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
  const nextauth = await getNextAuthParams(ctx);
  if (isEmailCallbackRoute(nextauth)) {
    return handleEmailSignInCallback(req, () => handler(req, ctx));
  }
  if (isEmailSignInRoute(nextauth) && env.AUTH_EMAIL_RATE_LIMIT > 0) {
    const limited = await limitEmailSignInByIp(req);
    if (limited) return limited;
  }
  return handler(req, ctx);
}
