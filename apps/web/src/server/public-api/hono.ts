import { OpenAPIHono } from "@hono/zod-openapi";
import { swaggerUI } from "@hono/swagger-ui";
import { Context, Next } from "hono";
import { handleError } from "./api-error";
import { env } from "~/env";
import { enforceApiRateLimit } from "~/server/public-api/rate-limit";
import { getTeamFromToken } from "~/server/public-api/auth";
import { isSelfHosted } from "~/utils/common";
import { UnsendApiError } from "./api-error";
import type { Team, ApiKey } from "@prisma/client";
import { logger } from "../logger/log";
import {
  bearerSecurity,
  registerApiComponents,
} from "~/server/public-api/openapi";

// Define AppEnv for Hono context
export type AppEnv = {
  Variables: {
    team: Team & {
      apiKeyId: number;
      apiKey: Pick<ApiKey, "domainId" | "permission">;
    };
  };
};

export function getApp() {
  const app = new OpenAPIHono<AppEnv>().basePath("/api");

  app.onError(handleError);

  // Auth and Team Middleware (runs before rate limiter)
  app.use("*", async (c: Context<AppEnv>, next: Next) => {
    if (
      c.req.path.startsWith("/api/v1/doc") ||
      c.req.path.startsWith("/api/v1/ui") ||
      c.req.path === "/api/health"
    ) {
      return next();
    }

    try {
      const team = await getTeamFromToken(c);
      const isSend =
        c.req.method === "POST" &&
        (c.req.path === "/api/v1/emails" ||
          c.req.path === "/api/v1/emails/batch");
      if (team.apiKey.permission === "SENDING" && !isSend) {
        throw new UnsendApiError({
          code: "FORBIDDEN",
          message:
            "SENDING API keys can only send email via POST /emails or POST /emails/batch.",
        });
      }
      c.set("team", team);
    } catch (error) {
      if (error instanceof UnsendApiError) {
        throw error;
      }
      logger.error({ err: error }, "Error in getTeamFromToken middleware");
      throw new UnsendApiError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Authentication failed",
      });
    }
    await next();
  });

  // Custom Rate Limiter Middleware
  app.use("*", async (c: Context<AppEnv>, next: Next) => {
    // Skip for self-hosted, or if team is not set (e.g. for public/doc paths not caught earlier)
    // or if the path is one of the explicitly skipped paths for auth.
    if (
      isSelfHosted() ||
      !c.var.team || // Team should be set by auth middleware for protected routes
      c.req.path.startsWith("/api/v1/doc") ||
      c.req.path.startsWith("/api/v1/ui") ||
      c.req.path === "/api/health"
    ) {
      return next();
    }

    await enforceApiRateLimit(c.var.team, c.res.headers);
    await next();
  });

  registerApiComponents(app);
  app.doc("/v1/doc", () => ({
    openapi: "3.0.0",
    info: {
      version: "1.0.0",
      title: "useSend API",
      description:
        "Cloud requests share a team limit (default: 2 requests per second). Check X-RateLimit-Limit, X-RateLimit-Remaining and X-RateLimit-Reset (Unix seconds). On 429 wait Retry-After seconds. Only single and batch email sends support Idempotency-Key, scoped to the team for 24 hours.",
    },
    servers: [{ url: `${env.NEXTAUTH_URL.replace(/\/+$/, "")}/api` }],
    security: bearerSecurity,
  }));

  app.get("/v1/ui", swaggerUI({ url: "/api/v1/doc" }));

  return app;
}

export type PublicAPIApp = OpenAPIHono<AppEnv>;
