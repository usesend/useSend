import { createRoute, z } from "@hono/zod-openapi";
import { TemplateInputSchema, TemplateSchema } from "~/lib/zod/template-schema";
import { PublicAPIApp } from "~/server/public-api/hono";
import { createTemplate } from "~/server/service/template-service";

const route = createRoute({
  method: "post",
  path: "/v1/templates",
  request: {
    body: {
      required: true,
      content: {
        "application/json": {
          schema: TemplateInputSchema.extend({
            name: z.string().min(1),
            subject: z.string().min(1),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      content: {
        "application/json": { schema: TemplateSchema },
      },
      description: "The created template",
    },
  },
});

function createTemplateHandler(app: PublicAPIApp) {
  app.openapi(route, async (c) => {
    const team = c.var.team;
    const body = c.req.valid("json");
    return c.json(await createTemplate(team.id, body));
  });
}

export default createTemplateHandler;
