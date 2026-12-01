import { handleMcpRequest } from "~/server/mcp/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** MCP endpoint (Streamable HTTP). Authenticate with a useSend API key. */
export async function POST(req: Request) {
  return handleMcpRequest(req);
}

export async function GET(req: Request) {
  return handleMcpRequest(req);
}

export async function DELETE(req: Request) {
  return handleMcpRequest(req);
}
