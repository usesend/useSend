import { createRoute, z } from "@hono/zod-openapi";
import { TemplateInputSchema, TemplateSchema } from "~/lib/zod/template-schema";
import { PublicAPIApp } from "~/server/public-api/hono";
import { updateTemplate } from "~/server/service/template-service";

const route = createRoute({
  method: "patch",
  path: "/v1/templates/{id}",
  request: {
    params: z.object({
      id: z.string().openapi({
        param: { name: "id", in: "path" },
        example: "clx1234567890",
      }),
    }),
    body: {
      required: true,
      content: {
        "application/json": { schema: TemplateInputSchema },
      },
    },
  },
  responses: {
    200: {
      content: {
        "application/json": { schema: TemplateSchema },
      },
      description: "The updated template",
    },
  },
});

function updateTemplateHandler(app: PublicAPIApp) {
  app.openapi(route, async (c) => {
    const team = c.var.team;
    const { id } = c.req.valid("param");
    const body = c.req.valid("json");
    return c.json(await updateTemplate(team.id, id, body));
  });
}

export default updateTemplateHandler;
