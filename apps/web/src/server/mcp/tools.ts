/**
 * Builds MCP tools from the public API's OpenAPI document, so every public
 * endpoint is available to MCP clients without a second definition.
 */

export type JsonSchema = Record<string, unknown>;

export type McpRoute = {
  method: "get" | "post" | "put" | "patch" | "delete";
  /** Path as registered with the API, e.g. /api/v1/templates/{id}. */
  path: string;
  pathParams: string[];
  queryParams: string[];
  hasBody: boolean;
};

export type McpTool = {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  route: McpRoute;
};

type OpenApiDoc = {
  paths?: Record<string, Record<string, OpenApiOperation | unknown>>;
  components?: { schemas?: Record<string, JsonSchema> };
};

type OpenApiParam = {
  name: string;
  in: string;
  required?: boolean;
  description?: string;
  schema?: JsonSchema;
};

type OpenApiOperation = {
  operationId?: string;
  summary?: string;
  description?: string;
  parameters?: OpenApiParam[];
  requestBody?: {
    content?: Record<string, { schema?: JsonSchema }>;
  };
};

const METHODS = ["get", "post", "put", "patch", "delete"] as const;
const MAX_DEPTH = 10;

/** Replaces $ref pointers with the component schema they point to. */
export function resolveRefs(
  schema: unknown,
  components: Record<string, JsonSchema>,
  depth = 0,
): JsonSchema {
  if (!schema || typeof schema !== "object") return {};
  const node = schema as JsonSchema;

  if (typeof node.$ref === "string") {
    const name = node.$ref.split("/").pop() ?? "";
    const target = components[name];
    if (!target || depth > MAX_DEPTH) return {};
    return resolveRefs(target, components, depth + 1);
  }

  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === "properties" && value && typeof value === "object") {
      out.properties = Object.fromEntries(
        Object.entries(value as JsonSchema).map(([k, v]) => [
          k,
          resolveRefs(v, components, depth + 1),
        ]),
      );
    } else if (key === "items") {
      out.items = resolveRefs(value, components, depth + 1);
    } else if (
      (key === "allOf" || key === "anyOf" || key === "oneOf") &&
      Array.isArray(value)
    ) {
      out[key] = value.map((v) => resolveRefs(v, components, depth + 1));
    } else {
      out[key] = value;
    }
  }
  return out;
}

/** A tool name MCP clients accept: letters, digits, underscore, max 64. */
function toolName(method: string, path: string, operationId?: string): string {
  if (operationId) {
    return operationId.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 64);
  }
  const segments = path
    .replace(/^\/api/, "")
    .split("/")
    .filter(Boolean)
    .filter((s) => s !== "v1")
    .map((s) => s.replace(/[{}]/g, ""));
  return [method, ...segments].join("_").replace(/[^a-zA-Z0-9_]/g, "_");
}

export function buildMcpTools(doc: OpenApiDoc): McpTool[] {
  const components = doc.components?.schemas ?? {};
  const tools: McpTool[] = [];
  const seen = new Set<string>();

  for (const [path, item] of Object.entries(doc.paths ?? {})) {
    for (const method of METHODS) {
      const op = item[method] as OpenApiOperation | undefined;
      if (!op) continue;

      const pathParams: string[] = [];
      const queryParams: string[] = [];
      const properties: JsonSchema = {};
      const required: string[] = [];

      for (const param of op.parameters ?? []) {
        if (param.in !== "path" && param.in !== "query") continue;
        const schema = resolveRefs(param.schema ?? {}, components);
        properties[param.name] = {
          ...schema,
          ...(param.description ? { description: param.description } : {}),
        };
        if (param.in === "path") {
          pathParams.push(param.name);
          required.push(param.name);
        } else {
          queryParams.push(param.name);
          if (param.required) required.push(param.name);
        }
      }

      const jsonBody = op.requestBody?.content?.["application/json"]?.schema;
      const body = jsonBody
        ? resolveRefs(jsonBody, components)
        : undefined;
      const hasBody = !!body;
      if (body) {
        const bodyProps = (body.properties ?? {}) as JsonSchema;
        for (const [name, schema] of Object.entries(bodyProps)) {
          // Path and query names win on a clash.
          if (name in properties) continue;
          properties[name] = schema;
        }
        for (const name of (body.required as string[] | undefined) ?? []) {
          if (!required.includes(name)) required.push(name);
        }
      }

      let name = toolName(method, path, op.operationId);
      if (seen.has(name)) {
        name = `${name}_${method}`.slice(0, 64);
      }
      seen.add(name);

      const description =
        [op.summary, op.description].filter(Boolean).join(". ") ||
        `${method.toUpperCase()} ${path}`;

      tools.push({
        name,
        description,
        inputSchema: {
          type: "object",
          properties,
          ...(required.length ? { required } : {}),
        },
        route: {
          method,
          path: path.startsWith("/api") ? path : `/api${path}`,
          pathParams,
          queryParams,
          hasBody,
        },
      });
    }
  }

  return tools;
}

/** Splits MCP arguments into the path, query string and JSON body. */
export function buildRequest(
  route: McpRoute,
  args: Record<string, unknown>,
): { url: string; body?: string } {
  let url = route.path;
  for (const name of route.pathParams) {
    const value = args[name];
    if (value === undefined || value === null) {
      throw new Error(`Missing required parameter: ${name}`);
    }
    url = url.replace(`{${name}}`, encodeURIComponent(String(value)));
  }

  const search = new URLSearchParams();
  for (const name of route.queryParams) {
    const value = args[name];
    if (value !== undefined && value !== null) {
      search.set(name, String(value));
    }
  }
  const query = search.toString();
  if (query) url = `${url}?${query}`;

  if (!route.hasBody) return { url };

  const reserved = new Set([...route.pathParams, ...route.queryParams]);
  const body: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (!reserved.has(key) && value !== undefined) body[key] = value;
  }
  return {
    url,
    body: Object.keys(body).length ? JSON.stringify(body) : undefined,
  };
}
