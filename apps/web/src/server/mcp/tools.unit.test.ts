import { describe, expect, it } from "vitest";
import { buildMcpTools, buildRequest, resolveRefs } from "~/server/mcp/tools";

const doc = {
  components: {
    schemas: {
      TemplateInput: {
        type: "object",
        properties: {
          name: { type: "string" },
          subject: { type: "string" },
        },
        required: ["name"],
      },
    },
  },
  paths: {
    "/v1/templates/{id}": {
      patch: {
        operationId: "updateTemplate",
        summary: "Update a template",
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" } },
        ],
        requestBody: {
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/TemplateInput" } },
          },
        },
      },
      delete: {
        summary: "Delete a template",
        parameters: [
          { name: "id", in: "path", required: true, schema: { type: "string" } },
        ],
      },
    },
    "/v1/templates": {
      get: {
        summary: "List templates",
        parameters: [
          { name: "page", in: "query", schema: { type: "integer" } },
        ],
      },
    },
  },
};

describe("buildMcpTools", () => {
  const tools = buildMcpTools(doc as never);
  const byName = new Map(tools.map((t) => [t.name, t]));

  it("names tools from operationId, or from method and path", () => {
    expect([...byName.keys()].sort()).toEqual(
      ["delete_templates_id", "get_templates", "updateTemplate"].sort(),
    );
  });

  it("flattens path, query and body fields into one input schema", () => {
    const update = byName.get("updateTemplate")!;
    expect(update.inputSchema.properties).toMatchObject({
      id: { type: "string" },
      name: { type: "string" },
      subject: { type: "string" },
    });
    expect(update.inputSchema.required).toEqual(["id", "name"]);
    expect(update.route.hasBody).toBe(true);
    expect(update.route.path).toBe("/api/v1/templates/{id}");
  });

  it("marks GET and DELETE as having no body", () => {
    expect(byName.get("get_templates")!.route.hasBody).toBe(false);
    expect(byName.get("delete_templates_id")!.route.hasBody).toBe(false);
  });

  it("resolves $ref pointers in schemas", () => {
    const resolved = resolveRefs(
      { $ref: "#/components/schemas/TemplateInput" },
      doc.components.schemas,
    );
    expect(resolved).toMatchObject({ type: "object" });
  });
});

describe("buildRequest", () => {
  const tools = buildMcpTools(doc as never);
  const update = tools.find((t) => t.name === "updateTemplate")!;
  const list = tools.find((t) => t.name === "get_templates")!;

  it("fills path params and sends the rest as a JSON body", () => {
    const built = buildRequest(update.route, {
      id: "tmpl 1",
      name: "Welcome",
      subject: "Hi",
    });
    expect(built.url).toBe("/api/v1/templates/tmpl%201");
    expect(JSON.parse(built.body!)).toEqual({ name: "Welcome", subject: "Hi" });
  });

  it("puts query params in the query string and omits the body", () => {
    const built = buildRequest(list.route, { page: 2 });
    expect(built.url).toBe("/api/v1/templates?page=2");
    expect(built.body).toBeUndefined();
  });

  it("fails clearly when a path param is missing", () => {
    expect(() => buildRequest(update.route, { name: "x" })).toThrow(
      "Missing required parameter: id",
    );
  });
});
