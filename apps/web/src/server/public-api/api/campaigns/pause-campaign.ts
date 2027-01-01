import {
  apiErrors,
  bearerSecurity,
  errorResponse,
} from "~/server/public-api/openapi";
import { createRoute, z } from "@hono/zod-openapi";
import { PublicAPIApp } from "~/server/public-api/hono";
import { assertCampaignInApiKeyScope } from "~/server/public-api/api-key-scope";
import {
  pauseCampaign,
} from "~/server/service/campaign-service";

const route = createRoute({
  operationId: "pauseCampaign",
  summary: "Pause a campaign",
  security: bearerSecurity,
  method: "post",
  path: "/v1/campaigns/{campaignId}/pause",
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
      description: "Pause a campaign",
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

function pauseCampaignHandle(app: PublicAPIApp) {
  app.openapi(route, async (c) => {
    const team = c.var.team;
    const campaignId = c.req.param("campaignId");
    await assertCampaignInApiKeyScope(team, campaignId);

    await pauseCampaign({
      campaignId,
      teamId: team.id,
    });

    return c.json({ success: true });
  });
}

export default pauseCampaignHandle;
