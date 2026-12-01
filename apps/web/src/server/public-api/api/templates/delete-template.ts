import { createRoute, z } from "@hono/zod-openapi";
import { PublicAPIApp } from "~/server/public-api/hono";
import { deleteTemplate } from "~/server/service/template-service";

const route = createRoute({
  method: "delete",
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
        "application/json": {
          schema: z.object({ success: z.boolean() }),
        },
      },
      description: "Template deleted",
    },
  },
});

function deleteTemplateHandler(app: PublicAPIApp) {
  app.openapi(route, async (c) => {
    const team = c.var.team;
    const { id } = c.req.valid("param");
    await deleteTemplate(team.id, id);
    return c.json({ success: true });
  });
}

export default deleteTemplateHandler;
