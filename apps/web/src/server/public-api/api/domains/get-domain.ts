import { domainParams } from "~/server/public-api/schemas/domain-params";
import {
  apiErrors,
  bearerSecurity,
  errorResponse,
} from "~/server/public-api/openapi";
import { createRoute } from "@hono/zod-openapi";
import { DomainSchema } from "~/lib/zod/domain-schema";
import { PublicAPIApp } from "~/server/public-api/hono";
import { UnsendApiError } from "../../api-error";
import { getDomain as getDomainService } from "~/server/service/domain-service";

const route = createRoute({
  operationId: "getDomain",
  summary: "Get a domain",
  security: bearerSecurity,
  method: "get",
  path: "/v1/domains/{id}",
  request: {
    params: domainParams,
  },
  responses: {
    ...apiErrors,
    400: errorResponse("BadRequest"),
    404: errorResponse("NotFound"),
    200: {
      content: {
        "application/json": {
          schema: DomainSchema,
        },
      },
      description: "Retrieve the domain",
    },
  },
});

function getDomain(app: PublicAPIApp) {
  app.openapi(route, async (c) => {
    const team = c.var.team;
    const id = c.req.valid("param").id;

    // Enforce API key domain restriction (if any)
    if (team.apiKey.domainId && team.apiKey.domainId !== id) {
      throw new UnsendApiError({
        code: "NOT_FOUND",
        message: "Domain not found",
      });
    }

    // Re-use service logic to enrich domain (verification status, DNS records, etc.)
    let enriched;
    try {
      enriched = await getDomainService(id, team.id);
    } catch (e) {
      throw new UnsendApiError({
        code: "INTERNAL_SERVER_ERROR",
        message: e instanceof Error ? e.message : "Internal server error",
      });
    }

    return c.json(enriched);
  });
}

export default getDomain;
