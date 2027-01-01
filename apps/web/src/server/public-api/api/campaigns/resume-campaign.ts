import {
  apiErrors,
  bearerSecurity,
  errorResponse,
} from "~/server/public-api/openapi";
import { createRoute, z } from "@hono/zod-openapi";
import { PublicAPIApp } from "~/server/public-api/hono";
import { assertCampaignInApiKeyScope } from "~/server/public-api/api-key-scope";
import {
  resumeCampaign,
} from "~/server/service/campaign-service";

const route = createRoute({
  operationId: "resumeCampaign",
  summary: "Resume a campaign",
  security: bearerSecurity,
  method: "post",
  path: "/v1/campaigns/{campaignId}/resume",
  request: {
    params: z.object({
      campaignId: z
        .string()
        .min(1)
        .openapi({
          param: {
            name: "campaignId",
            in: "path",
          },
          example: "cmp_123",
        }),
    }),
  },
  responses: {
    ...apiErrors,
    400: errorResponse("BadRequest"),
    404: errorResponse("NotFound"),
    200: {
      description: "Resume a campaign",
      content: {
        "application/json": {
          schema: z.object({
            success: z.boolean(),
          }),
        },
      },
    },
  },
});

function resumeCampaignHandle(app: PublicAPIApp) {
  app.openapi(route, async (c) => {
    const team = c.var.team;
    const campaignId = c.req.param("campaignId");
    await assertCampaignInApiKeyScope(team, campaignId);

    await resumeCampaign({
      campaignId,
      teamId: team.id,
    });

    return c.json({ success: true });
  });
}

export default resumeCampaignHandle;
