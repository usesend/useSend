import { createRoute, z } from "@hono/zod-openapi";
import { PublicAPIApp } from "~/server/public-api/hono";
import { getInboundEmail } from "~/server/service/inbound-read-service";

const InboundEmailSchema = z.object({
  id: z.number(),
  from: z.string(),
  to: z.array(z.string()),
  subject: z.string().nullable(),
  receivedAt: z.string().openapi({ example: "2026-12-01T14:30:00.000Z" }),
  domain: z.object({ id: z.number(), name: z.string() }),
  calendarMethod: z.string().nullable(),
  rsvpStatus: z.string().nullable(),
  rsvpAttendee: z.string().nullable(),
  eventUid: z.string().nullable(),
  text: z.string().nullable(),
  html: z.string().nullable(),
});

const route = createRoute({
  method: "get",
  path: "/v1/inbound/{id}",
  request: {
    params: z.object({
      id: z.coerce.number().int().openapi({
        param: { name: "id", in: "path" },
        example: 42,
      }),
    }),
  },
  responses: {
    200: {
      content: {
        "application/json": { schema: InboundEmailSchema },
      },
      description: "Retrieve one received message, including its text and HTML body",
    },
  },
});

function getInboundEmailHandler(app: PublicAPIApp) {
  app.openapi(route, async (c) => {
    const team = c.var.team;
    const { id } = c.req.valid("param");
    return c.json(await getInboundEmail(team.id, id, team.apiKey.domainId));
  });
}

export default getInboundEmailHandler;
