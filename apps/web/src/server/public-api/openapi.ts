import { z } from "@hono/zod-openapi";
import type { PublicAPIApp } from "~/server/public-api/hono";

export const bearerSecurity = [{ bearerAuth: [] }];

const responses = {
  BadRequest:
    "Invalid request or resource state. Schema validation failures include an issues array.",
  Unauthorized: "Missing authorization token.",
  Forbidden: "Invalid API key or insufficient permissions.",
  NotFound: "Resource not found or outside the API key's scope.",
  Conflict: "The resource already exists.",
  IdempotencyConflict:
    "The key is in use or the request body changed (NOT_UNIQUE). Retry only the original request after it finishes.",
  RateLimited:
    "Cloud team rate limit exceeded. Wait Retry-After seconds before retrying.",
  InternalError: "Unexpected server error.",
};

export function registerApiComponents(app: PublicAPIApp) {
  const registry = app.openAPIRegistry;
  registry.registerComponent("securitySchemes", "bearerAuth", {
    type: "http",
    scheme: "bearer",
  });
  registry.register(
    "ApiError",
    z.object({
      error: z.object({ code: z.string(), message: z.string() }),
    }),
  );
  // Hono's default validator returns the Zod result directly.
  registry.register(
    "ValidationError",
    z.object({
      success: z.literal(false),
      error: z.object({ issues: z.array(z.object({ message: z.string() })) }),
    }),
  );
  const error = { $ref: "#/components/schemas/ApiError" };
  for (const [name, description] of Object.entries(responses)) {
    const schema =
      name === "BadRequest"
        ? { oneOf: [error, { $ref: "#/components/schemas/ValidationError" }] }
        : error;
    registry.registerComponent("responses", name, {
      description,
      content: { "application/json": { schema } },
      ...(name === "RateLimited" && {
        headers: {
          "Retry-After": {
            description: "Seconds to wait",
            schema: { type: "integer" },
          },
        },
      }),
    });
  }
}

export function errorResponse(name: keyof typeof responses) {
  return { $ref: `#/components/responses/${name}` };
}

export const apiErrors = {
  401: errorResponse("Unauthorized"),
  403: errorResponse("Forbidden"),
  429: errorResponse("RateLimited"),
  500: errorResponse("InternalError"),
};
