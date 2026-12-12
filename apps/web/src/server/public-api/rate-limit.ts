import type { Team } from "@prisma/client";
import { logger } from "~/server/logger/log";
import { UnsendApiError } from "~/server/public-api/api-error";
import { getRedis, redisKey } from "~/server/redis";

const RATE_LIMIT_WINDOW_SECONDS = 1;

export async function enforceApiRateLimit(
  team: Pick<Team, "id" | "apiRateLimit">,
  headers?: Headers,
) {
  const limit = team.apiRateLimit ?? 2;
  const key = redisKey(`rl:${team.id}`);
  const redis = getRedis();

  let currentRequests: number;
  let ttl: number;

  try {
    currentRequests = await redis.incr(key);

    if (currentRequests === 1) {
      await redis.expire(key, RATE_LIMIT_WINDOW_SECONDS);
    }
    ttl = await redis.ttl(key);
  } catch (error) {
    logger.error({ err: error }, "Redis error during rate limiting");
    return;
  }

  const resetTime =
    Math.floor(Date.now() / 1000) + (ttl > 0 ? ttl : RATE_LIMIT_WINDOW_SECONDS);
  const remainingRequests = Math.max(0, limit - currentRequests);

  headers?.set("X-RateLimit-Limit", String(limit));
  headers?.set("X-RateLimit-Remaining", String(remainingRequests));
  headers?.set("X-RateLimit-Reset", String(resetTime));

  if (currentRequests > limit) {
    headers?.set(
      "Retry-After",
      String(ttl > 0 ? ttl : RATE_LIMIT_WINDOW_SECONDS),
    );
    throw new UnsendApiError({
      code: "RATE_LIMITED",
      message: `Rate limit exceeded. Try again in ${ttl > 0 ? ttl : RATE_LIMIT_WINDOW_SECONDS} seconds.`,
    });
  }
}
