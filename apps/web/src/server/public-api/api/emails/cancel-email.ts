import {
  apiErrors,
  bearerSecurity,
  errorResponse,
} from "~/server/public-api/openapi";
import { createRoute, z } from "@hono/zod-openapi";
import { PublicAPIApp } from "~/server/public-api/hono";
import { cancelEmail } from "~/server/service/email-service";
import { checkIsValidEmailIdWithDomainRestriction } from "../../api-utils";

const route = createRoute({
  operationId: "cancelScheduledEmail",
  summary: "Cancel a scheduled email",
  security: bearerSecurity,
  method: "post",
  path: "/v1/emails/{emailId}/cancel",
  request: {
    params: z.object({
      emailId: z
        .string()
        .min(3)
        .openapi({
          param: {
            name: "emailId",
            in: "path",
          },
          example: "cuiwqdj74rygf74",
        }),
    }),
  },
  responses: {
    ...apiErrors,
    400: errorResponse("BadRequest"),
    404: errorResponse("NotFound"),
    200: {
      content: {
        "application/json": {
          schema: z.object({ emailId: z.string().optional() }),
        },
      },
      description: "Scheduled email cancelled",
    },
  },
});

function cancelScheduledEmail(app: PublicAPIApp) {
  app.openapi(route, async (c) => {
    const team = c.var.team;
    const emailId = c.req.param("emailId");
    await checkIsValidEmailIdWithDomainRestriction(
      emailId,
      team.id,
      team.apiKey.domainId ?? undefined
    );

    await cancelEmail(emailId);

    return c.json({ emailId });
  });
}

export default cancelScheduledEmail;
