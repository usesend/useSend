import { createRoute, z } from "@hono/zod-openapi";
import { TemplateSchema } from "~/lib/zod/template-schema";
import { PublicAPIApp } from "~/server/public-api/hono";
import { listTemplates } from "~/server/service/template-service";

const route = createRoute({
  method: "get",
  path: "/v1/templates",
  request: {
    query: z.object({
      page: z.coerce.number().int().min(1).default(1).openapi({
        description: "Page number, starting at 1",
        example: 1,
      }),
    }),
  },
  responses: {
    200: {
      content: {
        "application/json": {
          schema: z.object({
            templates: z.array(TemplateSchema),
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
      description: "List the team's templates, newest first",
    },
  },
});

function getTemplates(app: PublicAPIApp) {
  app.openapi(route, async (c) => {
    const team = c.var.team;
    const { page } = c.req.valid("query");
    return c.json(await listTemplates(team.id, page));
  });
}

export default getTemplates;
