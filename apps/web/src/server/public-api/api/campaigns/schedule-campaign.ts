import {
  apiErrors,
  bearerSecurity,
  errorResponse,
} from "~/server/public-api/openapi";
import { createRoute, z } from "@hono/zod-openapi";
import { PublicAPIApp } from "~/server/public-api/hono";
import { assertCampaignInApiKeyScope } from "~/server/public-api/api-key-scope";
import {
  campaignScheduleSchema,
  CampaignScheduleInput,
  parseScheduledAt,
} from "~/server/public-api/schemas/campaign-schema";
import {
  scheduleCampaign as scheduleCampaignService,
} from "~/server/service/campaign-service";
const route = createRoute({
  operationId: "scheduleCampaign",
  summary: "Schedule a campaign",
  security: bearerSecurity,
  method: "post",
  path: "/v1/campaigns/{campaignId}/schedule",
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
    body: {
      required: true,
      content: {
        "application/json": {
          schema: campaignScheduleSchema,
        },
      },
    },
  },
  responses: {
    ...apiErrors,
    400: errorResponse("BadRequest"),
    404: errorResponse("NotFound"),
    200: {
      description: "Schedule a campaign",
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

function scheduleCampaign(app: PublicAPIApp) {
  app.openapi(route, async (c) => {
    const team = c.var.team;
    const campaignId = c.req.param("campaignId");
    await assertCampaignInApiKeyScope(team, campaignId);
    const body: CampaignScheduleInput = c.req.valid("json");

    await scheduleCampaignService({
      campaignId,
      teamId: team.id,
      scheduledAt: parseScheduledAt(body.scheduledAt),
      batchSize: body.batchSize,
    });

    return c.json({ success: true });
  });
}

export default scheduleCampaign;
