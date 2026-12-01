import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { app } from "~/server/public-api";
import { buildMcpTools, buildRequest, type McpTool } from "~/server/mcp/tools";

const SERVER_INFO = { name: "usesend", version: "1.0.0" };

let cachedTools: McpTool[] | undefined;

/** Tools come from the public API's OpenAPI document, built once per process. */
function getTools(): McpTool[] {
  if (!cachedTools) {
    const doc = app.getOpenAPIDocument({
      openapi: "3.0.0",
      info: { title: "useSend API", version: "1.0.0" },
    });
    cachedTools = buildMcpTools(doc as never);
  }
  return cachedTools;
}

function bearerToken(req: Request): string | null {
  const header = req.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  return match?.[1] ?? null;
}

/**
 * Serves MCP over Streamable HTTP. Every request needs the team's API key as
 * a Bearer token. Tool calls run through the public API in-process, so the
 * same auth, scoping and rate limits apply as for direct REST calls.
 */
export async function handleMcpRequest(req: Request): Promise<Response> {
  const apiKey = bearerToken(req);
  if (!apiKey) {
    return Response.json(
      { error: { code: -32001, message: "Missing Bearer API key" } },
      {
        status: 401,
        headers: { "WWW-Authenticate": 'Bearer realm="usesend"' },
      },
    );
  }

  const tools = getTools();
  const toolsByName = new Map(tools.map((tool) => [tool.name, tool]));

  const server = new Server(SERVER_INFO, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      inputSchema: tool.inputSchema as {
        type: "object";
        properties?: Record<string, unknown>;
        required?: string[];
      },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const tool = toolsByName.get(request.params.name);
    if (!tool) {
      return {
        content: [{ type: "text", text: `Unknown tool: ${request.params.name}` }],
        isError: true,
      };
    }

    let built: { url: string; body?: string };
    try {
      built = buildRequest(
        tool.route,
        (request.params.arguments ?? {}) as Record<string, unknown>,
      );
    } catch (e) {
      return {
        content: [{ type: "text", text: (e as Error).message }],
        isError: true,
      };
    }

    const res = await app.request(built.url, {
      method: tool.route.method.toUpperCase(),
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        accept: "application/json",
      },
      body: built.body,
    });

    return {
      content: [{ type: "text", text: await res.text() }],
      isError: !res.ok,
    };
  });

  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
  });
  await server.connect(transport);
  return transport.handleRequest(req);
}
