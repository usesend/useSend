import {
  apiErrors,
  bearerSecurity,
  errorResponse,
} from "~/server/public-api/openapi";
import { createRoute, z } from "@hono/zod-openapi";
import { CampaignStatus } from "@prisma/client";
import { PublicAPIApp } from "~/server/public-api/hono";
import { getCampaigns as listCampaigns } from "~/server/service/campaign-draft-service";

const statuses = Object.values(CampaignStatus) as [CampaignStatus];

const route = createRoute({
	operationId: "listCampaigns",
	summary: "List campaigns",
	security: bearerSecurity,
	method: "get",
	path: "/v1/campaigns",
	request: {
		query: z.object({
			page: z.string().optional().openapi({
				description: "Page number for pagination (default: 1)",
				example: "1",
			}),
			status: z.enum(statuses).optional().openapi({
				description: "Filter campaigns by status",
				example: "DRAFT",
			}),
			search: z.string().optional().openapi({
				description: "Search campaigns by name or subject",
				example: "newsletter",
			}),
		}),
	},
	responses: {
		...apiErrors,
		400: errorResponse("BadRequest"),
		200: {
			description: "Get list of campaigns",
			content: {
				"application/json": {
					schema: z.object({
						campaigns: z.array(
							z.object({
								id: z.string(),
								name: z.string(),
								from: z.string(),
								subject: z.string(),
								createdAt: z.string().datetime(),
								updatedAt: z.string().datetime(),
								status: z.string(),
								scheduledAt: z.string().datetime().nullable(),
								total: z.number().int(),
								sent: z.number().int(),
								delivered: z.number().int(),
								unsubscribed: z.number().int(),
							})
						),
						totalPage: z.number().int(),
					}),
				},
			},
		},
	},
});

function getCampaigns(app: PublicAPIApp) {
	app.openapi(route, async (c) => {
		const team = c.var.team;
		const { page, status, search } = c.req.valid("query");
		const result = await listCampaigns(team.id, {
			page: page ? Number(page) : 1,
			status,
			search,
			domainId: team.apiKey.domainId,
		});
		return c.json(result);
	});
}

export default getCampaigns;
