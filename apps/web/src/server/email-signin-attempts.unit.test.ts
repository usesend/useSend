import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const store = new Map<string, number>();
  const redis = {
    incr: vi.fn(async (key: string) => {
      const next = (store.get(key) ?? 0) + 1;
      store.set(key, next);
      return next;
    }),
    expire: vi.fn(async () => 1),
    get: vi.fn(async (key: string) => {
      const value = store.get(key);
      return value === undefined ? null : String(value);
    }),
    del: vi.fn(async (key: string) => {
      store.delete(key);
      return 1;
    }),
  };
  return {
    store,
    redis,
    deleteMany: vi.fn(async () => ({ count: 1 })),
  };
});

vi.mock("~/server/redis", () => ({
  getRedis: () => mocks.redis,
  redisKey: (key: string) => `test:${key}`,
}));

vi.mock("~/server/db", () => ({
  db: { verificationToken: { deleteMany: mocks.deleteMany } },
}));

vi.mock("~/server/logger/log", () => ({
  logger: { warn: vi.fn(), error: vi.fn() },
}));

import {
  EMAIL_SIGNIN_ATTEMPT_WINDOW_SECONDS,
  MAX_EMAIL_SIGNIN_FAILURES,
  clearEmailSignInLock,
  handleEmailSignInCallback,
  isEmailCallbackRoute,
  isEmailVerificationFailure,
  normalizeSignInEmail,
} from "~/server/email-signin-attempts";

const BASE = "https://app.example.com/api/auth";

function callbackRequest(email: string | null, token = "abcde") {
  const params = new URLSearchParams({ token });
  if (email !== null) params.set("email", email);
  return new Request(`${BASE}/callback/email?${params}`);
}

function redirect(location: string) {
  return new Response(null, { status: 302, headers: { Location: location } });
}

const wrongCode = () =>
  Promise.resolve(redirect(`${BASE}/error?error=Verification`));
const rightCode = () =>
  Promise.resolve(redirect("https://app.example.com/dashboard"));

const KEY = "test:auth-email-attempts:user@example.com";

describe("email sign-in attempt limit", () => {
  beforeEach(() => {
    mocks.store.clear();
    vi.clearAllMocks();
  });

  it("normalizes the address like NextAuth", () => {
    expect(normalizeSignInEmail("  User@Example.COM ")).toBe(
      "user@example.com",
    );
  });

  it("detects NextAuth's wrong-code redirect", () => {
    expect(
      isEmailVerificationFailure(redirect(`${BASE}/error?error=Verification`)),
    ).toBe(true);
    expect(
      isEmailVerificationFailure(redirect(`${BASE}/error?error=AccessDenied`)),
    ).toBe(false);
    expect(
      isEmailVerificationFailure(redirect("https://app.example.com/dashboard")),
    ).toBe(false);
    expect(isEmailVerificationFailure(new Response("ok"))).toBe(false);
  });

  it("matches the email callback route only", () => {
    expect(isEmailCallbackRoute(["callback", "email"])).toBe(true);
    expect(isEmailCallbackRoute(["callback", "email", "extra"])).toBe(true);
    expect(isEmailCallbackRoute(["callback", "github"])).toBe(false);
    expect(isEmailCallbackRoute(["signin", "email"])).toBe(false);
    expect(isEmailCallbackRoute(undefined)).toBe(false);
  });

  it("revokes codes after the limit and rejects further attempts", async () => {
    for (let i = 1; i < MAX_EMAIL_SIGNIN_FAILURES; i++) {
      await handleEmailSignInCallback(
        callbackRequest("user@example.com"),
        wrongCode,
      );
    }
    expect(mocks.deleteMany).not.toHaveBeenCalled();
    expect(mocks.redis.expire).toHaveBeenCalledWith(
      KEY,
      EMAIL_SIGNIN_ATTEMPT_WINDOW_SECONDS,
    );

    await handleEmailSignInCallback(
      callbackRequest("User@Example.com"),
      wrongCode,
    );
    expect(mocks.deleteMany).toHaveBeenCalledWith({
      where: { identifier: "user@example.com" },
    });

    const handle = vi.fn(rightCode);
    const res = await handleEmailSignInCallback(
      callbackRequest("user@example.com"),
      handle,
    );
    expect(handle).not.toHaveBeenCalled();
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      "/api/auth/error?error=Verification",
    );
  });

  it("resets the counter after a successful sign-in", async () => {
    await handleEmailSignInCallback(
      callbackRequest("user@example.com"),
      wrongCode,
    );
    await handleEmailSignInCallback(
      callbackRequest("user@example.com"),
      wrongCode,
    );
    const res = await handleEmailSignInCallback(
      callbackRequest("user@example.com"),
      rightCode,
    );
    expect(res.headers.get("location")).toBe(
      "https://app.example.com/dashboard",
    );
    expect(mocks.store.has(KEY)).toBe(false);
  });

  it("counts the email NextAuth uses when the parameter is repeated", async () => {
    const req = new Request(
      `${BASE}/callback/email?email=other@example.com&email=user@example.com&token=abcde`,
    );
    await handleEmailSignInCallback(req, wrongCode);
    expect(mocks.store.get(KEY)).toBe(1);
  });

  it("rejects a callback without an email", async () => {
    const handle = vi.fn(rightCode);
    const res = await handleEmailSignInCallback(callbackRequest(null), handle);
    expect(handle).not.toHaveBeenCalled();
    expect(res.headers.get("location")).toBe(
      "/api/auth/error?error=Verification",
    );
  });

  it("fails open when Redis is unavailable", async () => {
    mocks.redis.incr.mockRejectedValueOnce(new Error("down"));
    const handle = vi.fn(rightCode);
    await handleEmailSignInCallback(
      callbackRequest("user@example.com"),
      handle,
    );
    expect(handle).toHaveBeenCalledOnce();
  });

  it("requesting a new code clears a lock but not an in-progress count", async () => {
    mocks.store.set(KEY, 2);
    await clearEmailSignInLock("user@example.com");
    expect(mocks.store.get(KEY)).toBe(2);
    expect(mocks.deleteMany).not.toHaveBeenCalled();

    mocks.store.set(KEY, MAX_EMAIL_SIGNIN_FAILURES + 3);
    await clearEmailSignInLock(" USER@example.com");
    expect(mocks.store.has(KEY)).toBe(false);
    expect(mocks.deleteMany).toHaveBeenCalledWith({
      where: { identifier: "user@example.com" },
    });
  });
});
