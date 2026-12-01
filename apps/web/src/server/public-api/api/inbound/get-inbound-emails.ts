import { createRoute, z } from "@hono/zod-openapi";
import { PublicAPIApp } from "~/server/public-api/hono";
import {
  INBOUND_PAGE_SIZE_MAX,
  listInboundEmails,
} from "~/server/service/inbound-read-service";

const InboundEmailSummarySchema = z.object({
  id: z.number(),
  from: z.string(),
  to: z.array(z.string()),
  subject: z.string().nullable(),
  receivedAt: z.string().openapi({ example: "2026-12-01T14:30:00.000Z" }),
  domain: z.object({ id: z.number(), name: z.string() }),
  calendarMethod: z.string().nullable(),
  rsvpStatus: z.string().nullable(),
  rsvpAttendee: z.string().nullable(),
});

const route = createRoute({
  method: "get",
  path: "/v1/inbound",
  request: {
    query: z.object({
      page: z.coerce.number().int().min(1).default(1).openapi({
        description: "Page number, starting at 1",
        example: 1,
      }),
      limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(INBOUND_PAGE_SIZE_MAX)
        .default(20)
        .openapi({ description: "Items per page, up to 100", example: 20 }),
      domainId: z.coerce.number().int().optional().openapi({
        description: "Only return mail received on this domain",
      }),
    }),
  },
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({
            emails: z.array(InboundEmailSummarySchema),
            pagination: z.object({
              page: z.number(),
              limit: z.number(),
              totalCount: z.number(),
              totalPages: z.number(),
              hasNext: z.boolean(),
              hasPrev: z.boolean(),
            }),
          }),
        },
      },
      description:
        "List mail received on the team's verified domains, newest first. Bodies are not included; fetch one message for its text and HTML.",
    },
  },
});

function getInboundEmails(app: PublicAPIApp) {
  app.openapi(route, async (c) => {
    const team = c.var.team;
    const { page, limit, domainId } = c.req.valid("query");
    return c.json(
      await listInboundEmails(team.id, {
        page,
        limit,
        domainId,
        restrictedDomainId: team.apiKey.domainId,
      }),
    );
  });
}

export default getInboundEmails;
