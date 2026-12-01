import { createRoute, z } from "@hono/zod-openapi";
import { TemplateSchema } from "~/lib/zod/template-schema";
import { PublicAPIApp } from "~/server/public-api/hono";
import { getTemplate } from "~/server/service/template-service";

const route = createRoute({
  method: "get",
  path: "/v1/templates/{id}",
  request: {
    params: z.object({
      id: z.string().openapi({
        param: { name: "id", in: "path" },
        example: "clx1234567890",
      }),
    }),
  },
  responses: {
    200: {
      content: {
        "application/json": { schema: TemplateSchema },
      },
      description: "Retrieve a template",
    },
  },
});

function getTemplateHandler(app: PublicAPIApp) {
  app.openapi(route, async (c) => {
    const team = c.var.team;
    const { id } = c.req.valid("param");
    return c.json(await getTemplate(team.id, id));
  });
}

export default getTemplateHandler;
