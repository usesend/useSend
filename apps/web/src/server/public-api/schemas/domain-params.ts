import { z } from "@hono/zod-openapi";

export const domainParams = z.object({
  // Path segments are strings. Coercion alone also accepts null as zero,
  // which makes the OpenAPI generator treat the parameter as optional.
  id: z
    .preprocess(
      (value) => (typeof value === "string" ? Number(value) : value),
      z.number(),
    )
    .openapi({
      param: { name: "id", in: "path" },
      example: 1,
    }),
});
