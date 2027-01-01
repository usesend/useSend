import { domainParams } from "~/server/public-api/schemas/domain-params";
import {
  apiErrors,
  bearerSecurity,
  errorResponse,
} from "~/server/public-api/openapi";
import { createRoute, z } from "@hono/zod-openapi";
import { PublicAPIApp } from "../../hono";
import { db } from "~/server/db";
import { UnsendApiError } from "../../api-error";
import { deleteDomain as deleteDomainService } from "~/server/service/domain-service";

const route = createRoute({
  operationId: "deleteDomain",
  summary: "Delete a domain",
  security: bearerSecurity,
  method: "delete",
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
          schema: z.object({
            id: z.number(),
            success: z.boolean(),
            message: z.string(),
          }),
        },
      },
      description: "Domain deleted successfully",
    },
  },
});

function deleteDomain(app: PublicAPIApp) {
  app.openapi(route, async (c) => {
    const team = c.var.team;
    const domainId = c.req.valid("param").id;

    // Enforce API key domain restriction
    if (team.apiKey.domainId && team.apiKey.domainId !== domainId) {
      throw new UnsendApiError({
        code: "FORBIDDEN",
        message: "API key doesn't have access to this domain",
      });
    }

    const domain = await db.domain.findFirst({
      where: {
        id: domainId,
        teamId: team.id,
      },
    });

    if (!domain) {
      throw new UnsendApiError({
        code: "NOT_FOUND",
        message: "Domain not found",
      });
    }

    const deletedDomain = await deleteDomainService(domainId);

    return c.json({
      id: deletedDomain.id,
      success: true,
      message: "Domain deleted successfully",
    });
  });
}

export default deleteDomain;
