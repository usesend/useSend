import { fileURLToPath } from "node:url";
import { format } from "prettier";
import { expect, it, vi } from "vitest";
import { app } from "~/server/public-api";
import { domainParams } from "~/server/public-api/schemas/domain-params";

vi.mock("~/env", () => ({ env: { NEXTAUTH_URL: "https://app.usesend.com/" } }));
vi.mock("~/server/public-api/auth", () => ({}));
vi.mock("~/server/public-api/api-key-scope", () => ({}));
vi.mock("~/server/service/campaign-service", () => ({}));
vi.mock("~/server/service/campaign-draft-service", () => ({}));
vi.mock("~/server/service/contact-service", () => ({}));
vi.mock("~/server/service/contact-book-service", () => ({}));
vi.mock("~/server/service/dashboard-service", () => ({}));
vi.mock("~/server/service/domain-service", () => ({}));
vi.mock("~/server/service/email-service", () => ({}));

it("parses numeric domain path segments without accepting a missing or null ID", () => {
  expect(domainParams.parse({ id: "42" })).toEqual({ id: 42 });
  for (const id of [undefined, null, "invalid"]) {
    expect(domainParams.safeParse({ id }).success).toBe(false);
  }
});

it("publishes the authenticated API contract used by the docs and SDK", async () => {
  const response = await app.request("/api/v1/doc");
  expect(response.status).toBe(200);
  const doc = (await response.json()) as ReturnType<
    typeof app.getOpenAPIDocument
  >;
  const security = [{ bearerAuth: [] }];
  expect(doc.servers?.[0]?.url).toBe("https://app.usesend.com/api");
  expect(doc.security).toEqual(security);
  expect(doc.components?.securitySchemes?.bearerAuth).toMatchObject({
    type: "http",
    scheme: "bearer",
  });
  expect(doc.components?.schemas?.ApiError).toMatchObject({
    required: ["error"],
    properties: { error: { required: ["code", "message"] } },
  });
  const ids = new Set<string>();
  for (const [path, item] of Object.entries(doc.paths)) {
    const names = Array.from(path.matchAll(/\{([^}]+)\}/g), (m) => m[1]).sort();
    for (const method of ["get", "post", "put", "patch", "delete"] as const) {
      const op = item[method];
      if (!op) continue;
      expect(op.operationId).toMatch(/^[a-z][a-zA-Z0-9]+$/);
      expect(ids.has(op.operationId!)).toBe(false);
      ids.add(op.operationId!);
      expect(op.summary?.trim()).toBeTruthy();
      expect(op.security).toEqual(security);
      const params = (op.parameters ?? []).flatMap((p) =>
        "in" in p && p.in === "path" ? [p] : [],
      );
      expect(params.map((p) => p.name).sort()).toEqual(names);
      for (const param of params) {
        expect(param.required).toBe(true);
        expect(param.schema).toHaveProperty("type");
        expect(param.schema).not.toHaveProperty("nullable", true);
      }
      expect(op.responses[200]).toHaveProperty("description");
      for (const status of [401, 403, 429, 500]) {
        const error = op.responses[status];
        expect(error).toHaveProperty("$ref");
        if (error && "$ref" in error) {
          const name = error.$ref.split("/").at(-1)!;
          expect(doc.components?.responses?.[name]).toMatchObject({
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ApiError" },
              },
            },
          });
        }
      }
      if (names.length || op.requestBody || op.parameters?.length) {
        expect(op.responses[400]).toBeDefined();
      }
      if (names.length) expect(op.responses[404]).toBeDefined();
      if (
        method === "post" &&
        ["/v1/emails", "/v1/emails/batch", "/v1/domains"].includes(path)
      ) {
        expect(op.responses[409]).toBeDefined();
      }
    }
  }
  expect(ids.size).toBe(33);
  expect(JSON.stringify(doc)).not.toContain("Retrieve the user");
  const docs = new URL("../../../../docs/", import.meta.url);
  const json = JSON.stringify(doc);
  await expect(await format(json, { parser: "json" })).toMatchFileSnapshot(
    fileURLToPath(new URL("api-reference/openapi.json", docs)),
  );
  // Mintlify omits generated operation schemas from llms-full.txt.
  await expect(`\`\`\`json\n${json}\n\`\`\`\n`).toMatchFileSnapshot(
    fileURLToPath(new URL("snippets/openapi.mdx", docs)),
  );
});
