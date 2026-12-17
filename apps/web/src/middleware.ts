import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { env } from "~/env";

export const config = { runtime: "nodejs" };

const header = "x-origin-auth";
const digest = (value: string) => createHash("sha256").update(value).digest();
const observed = new Set<string>();

function observeHeader(host: string, present: boolean) {
  // During rollout, log each state once per process for each known app host.
  if (host !== "app.usesend.com" && host !== "app.unsend.dev") return;
  const key = `${host}:${present}`;
  if (observed.has(key)) return;
  observed.add(key);
  console.info(JSON.stringify({ message: "Origin header", host, present }));
}

export function middleware(request: NextRequest) {
  const expected = env.ORIGIN_AUTH_SECRET;
  if (!expected && !env.NEXT_PUBLIC_IS_CLOUD) return NextResponse.next();

  const provided = request.headers.get(header);
  const healthCheck =
    request.nextUrl.pathname === "/api/health" &&
    (request.method === "GET" || request.method === "HEAD");

  if (expected && !healthCheck) {
    if (!provided || !timingSafeEqual(digest(provided), digest(expected))) {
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
