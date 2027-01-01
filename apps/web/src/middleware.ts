import { NextResponse, type NextRequest } from "next/server";
import { env } from "~/env";

// Keep the default Edge runtime. Next.js 15.5 Node middleware doesn't await
// body cloning, so handlers can receive only the tail of a streamed POST.
const header = "x-origin-auth";
const observed = new Set<string>();
const encoder = new TextEncoder();

async function digest(value: string) {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(value)),
  );
}

async function matchesSecret(provided: string, expected: string) {
  const [a, b] = await Promise.all([digest(provided), digest(expected)]);
  // Compare all 32 bytes without branching on the first mismatch.
  let difference = 0;
  for (let i = 0; i < a.length; i++) {
    difference |= a[i]! ^ b[i]!;
  }
  return difference === 0;
}

function observeHeader(host: string, present: boolean) {
  // During rollout, log each state once per process for each known app host.
  if (host !== "app.usesend.com" && host !== "app.unsend.dev") return;
  const key = `${host}:${present}`;
  if (observed.has(key)) return;
  observed.add(key);
  console.info(JSON.stringify({ message: "Origin header", host, present }));
}

export async function middleware(request: NextRequest) {
  const expected = env.ORIGIN_AUTH_SECRET;
  if (!expected && !env.NEXT_PUBLIC_IS_CLOUD) return NextResponse.next();

  const provided = request.headers.get(header);
  const healthCheck =
    request.nextUrl.pathname === "/api/health" &&
    (request.method === "GET" || request.method === "HEAD");

  if (expected && !healthCheck) {
    if (!provided || !(await matchesSecret(provided, expected))) {
      return new NextResponse("Forbidden", {
        status: 403,
        headers: { "Cache-Control": "no-store" },
      });
    }
  } else if (!expected && !healthCheck) {
    // Next's URL can use the server's internal bind address.
    const host = request.headers.get("host") ?? request.nextUrl.hostname;
    observeHeader(host, Boolean(provided));
  }

  if (provided === null) return NextResponse.next();

  // Keep the proxy credential out of handlers and any forwarded requests.
  const headers = new Headers(request.headers);
  headers.delete(header);
  return NextResponse.next({ request: { headers } });
}
