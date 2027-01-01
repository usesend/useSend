import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as middlewareModule from "~/middleware";

const { middleware } = middlewareModule;
const secret = "a".repeat(64);
const env = vi.hoisted(() => ({
  ORIGIN_AUTH_SECRET: undefined as string | undefined,
  NEXT_PUBLIC_IS_CLOUD: true,
}));
vi.mock("~/env", () => ({ env }));

function request(path: string, value?: string, method = "GET") {
  const headers = new Headers({ "content-type": "application/json" });
  if (value !== undefined) headers.set("X-Origin-Auth", value);
  return new NextRequest(`https://app.usesend.com${path}`, { headers, method });
}

function expectCredentialStripped(response: Response) {
  expect(response.headers.get("x-middleware-next")).toBe("1");
  expect(response.headers.get("x-middleware-request-content-type")).toBe(
    "application/json",
  );
  expect(response.headers.has("x-middleware-request-x-origin-auth")).toBe(
    false,
  );
}

describe("origin authentication", () => {
  beforeEach(() => {
    env.ORIGIN_AUTH_SECRET = secret;
    env.NEXT_PUBLIC_IS_CLOUD = true;
  });

  it("avoids the Next.js 15.5 Node middleware body cloning race", () => {
    expect(middlewareModule).not.toMatchObject({
      config: { runtime: "nodejs" },
    });
  });

  it("leaves unconfigured self-hosted requests untouched", async () => {
    env.NEXT_PUBLIC_IS_CLOUD = false;
    env.ORIGIN_AUTH_SECRET = undefined;
    const response = await middleware(request("/", "custom"));
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.has("x-middleware-override-headers")).toBe(false);
  });

  it("allows traffic before enforcement and logs presence without the credential", async () => {
    env.ORIGIN_AUTH_SECRET = undefined;
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    for (const value of [undefined, secret, secret]) {
      const response = await middleware(request("/", value));
      if (value) expectCredentialStripped(response);
      else expect(response.headers.get("x-middleware-next")).toBe("1");
    }
    expect(log.mock.calls.map(([line]) => JSON.parse(line).present)).toEqual([
      false,
      true,
    ]);
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
  });

  it("observes the legacy host even when Next uses an internal URL", async () => {
    env.ORIGIN_AUTH_SECRET = undefined;
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const req = new NextRequest("http://localhost:3000/api/ses_callback", {
      headers: { host: "app.unsend.dev", "x-origin-auth": secret },
    });
    await middleware(req);
    expect(JSON.parse(log.mock.calls[0]![0])).toMatchObject({
      host: "app.unsend.dev",
      present: true,
    });
  });

  it.each([undefined, "", "short", "b".repeat(64), `${secret}, ${secret}`])(
    "rejects missing, invalid or multiple credentials (case %#)",
    async (value) => {
      const response = await middleware(request("/", value));
      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
    },
  );

  it.each(["GET", "HEAD"])("allows the %s health check", async (method) => {
    const response = await middleware(
      request("/api/health", undefined, method),
    );
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expectCredentialStripped(
      await middleware(request("/api/health", secret, method)),
    );
  });

  it.each([
    ["POST", "/api/health"],
    ["GET", "/api/health/details"],
    ["GET", "/login"],
    ["GET", "/_next/static/chunk.js"],
    ["POST", "/api/v1/emails"],
    ["POST", "/api/v1/emails/batch"],
    ["POST", "/api/ses_callback"],
    ["POST", "/api/webhook/stripe"],
    ["GET", "/api/auth/callback/google"],
    ["GET", "/api/auth/callback/github"],
  ])(
    "protects %s %s and strips only the proxy credential",
    async (method, path) => {
      const denied = await middleware(request(path, undefined, method));
      expect(denied.status).toBe(403);
      expectCredentialStripped(await middleware(request(path, secret, method)));
    },
  );
});
