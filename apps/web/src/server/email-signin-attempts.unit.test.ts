import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const store = new Map<string, number>();
  const redis = {
    // Stands in for the INCR + EXPIRE Lua script.
    eval: vi.fn(
      async (_script: string, _numKeys: number, key: string, _ttl: number) => {
        const next = (store.get(key) ?? 0) + 1;
        store.set(key, next);
        return next;
      },
    ),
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
  REDIS_TIMEOUT_MS,
  handleEmailSignInCallback,
  isEmailCallbackRoute,
  isEmailVerificationFailure,
  normalizeSignInEmail,
  prepareNewEmailSignInCode,
  toNextAuthIdentifier,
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

function callbackPost(email: string, token = "abcde") {
  const params = new URLSearchParams({ email, token });
  return new Request(`${BASE}/callback/email?${params}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ json: "true" }),
  });
}

/** What NextAuth's route handler returns for `json=true` requests. */
function jsonResult(url: string) {
  return new Response(JSON.stringify({ url }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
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
    expect(toNextAuthIdentifier("User@Example.com,other.com")).toBe(
      "user@example.com",
    );
    expect(toNextAuthIdentifier("not-an-email")).toBeNull();
    expect(toNextAuthIdentifier("a@b@example.com")).toBeNull();
  });

  it("detects NextAuth's wrong-code result", async () => {
    expect(
      await isEmailVerificationFailure(
        redirect(`${BASE}/error?error=Verification`),
      ),
    ).toBe(true);
    expect(
      await isEmailVerificationFailure(
        jsonResult(`${BASE}/error?error=Verification`),
      ),
    ).toBe(true);
    expect(
      await isEmailVerificationFailure(
        redirect(`${BASE}/error?error=AccessDenied`),
      ),
    ).toBe(false);
    expect(
      await isEmailVerificationFailure(
        redirect("https://app.example.com/dashboard"),
      ),
    ).toBe(false);
    expect(await isEmailVerificationFailure(new Response("ok"))).toBe(false);
  });

  it("matches the email callback route only", () => {
    expect(isEmailCallbackRoute(["callback", "email"])).toBe(true);
    expect(isEmailCallbackRoute(["callback", "email", "extra"])).toBe(true);
    expect(isEmailCallbackRoute(["callback", "github"])).toBe(false);
    expect(isEmailCallbackRoute(["signin", "email"])).toBe(false);
    expect(isEmailCallbackRoute(undefined)).toBe(false);
  });

  it("counts attempts with the windowed, atomic increment", async () => {
    await handleEmailSignInCallback(
      callbackRequest("user@example.com"),
      wrongCode,
    );
    expect(mocks.redis.eval).toHaveBeenCalledWith(
      expect.stringContaining("EXPIRE"),
      1,
      KEY,
      EMAIL_SIGNIN_ATTEMPT_WINDOW_SECONDS,
    );
  });

  it("revokes codes after the limit and rejects further attempts", async () => {
    for (let i = 1; i < MAX_EMAIL_SIGNIN_FAILURES; i++) {
      await handleEmailSignInCallback(
        callbackRequest("user@example.com"),
        wrongCode,
      );
    }
    expect(mocks.deleteMany).not.toHaveBeenCalled();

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

  it("holds the limit when the callback is POSTed with json=true", async () => {
    const jsonWrongCode = () =>
      Promise.resolve(jsonResult(`${BASE}/error?error=Verification`));

    for (let i = 0; i < MAX_EMAIL_SIGNIN_FAILURES; i++) {
      const res = await handleEmailSignInCallback(
        callbackPost("user@example.com"),
        jsonWrongCode,
      );
      expect(res.status).toBe(200);
    }
    // The 5th JSON failure is detected and revokes the codes.
    expect(mocks.deleteMany).toHaveBeenCalledWith({
      where: { identifier: "user@example.com" },
    });

    // Further attempts never reach NextAuth, whatever the response mode.
    const handle = vi.fn(() =>
      Promise.resolve(jsonResult("https://app.example.com/dashboard")),
    );
    const res = await handleEmailSignInCallback(
      callbackPost("user@example.com"),
      handle,
    );
    expect(handle).not.toHaveBeenCalled();
    // Answered in the same `{ url }` format NextAuth uses for json=true.
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(await res.json()).toEqual({
      url: "/api/auth/error?error=Verification",
    });

    // A POST without json=true still gets a redirect.
    const plainPost = new Request(
      `${BASE}/callback/email?email=user@example.com&token=abcde`,
      { method: "POST" },
    );
    const redirected = await handleEmailSignInCallback(plainPost, handle);
    expect(redirected.status).toBe(302);
    expect(redirected.headers.get("location")).toBe(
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

  it("resets the counter after a successful json=true sign-in", async () => {
    await handleEmailSignInCallback(callbackPost("user@example.com"), () =>
      Promise.resolve(jsonResult(`${BASE}/error?error=Verification`)),
    );
    expect(mocks.store.get(KEY)).toBe(1);
    await handleEmailSignInCallback(callbackPost("user@example.com"), () =>
      Promise.resolve(jsonResult("https://app.example.com/dashboard")),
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
    mocks.redis.eval.mockRejectedValueOnce(new Error("down"));
    const handle = vi.fn(rightCode);
    await handleEmailSignInCallback(
      callbackRequest("user@example.com"),
      handle,
    );
    expect(handle).toHaveBeenCalledOnce();
  });

  it("fails open when Redis does not answer", async () => {
    vi.useFakeTimers();
    try {
      mocks.redis.eval.mockReturnValueOnce(new Promise<number>(() => {}));
      const handle = vi.fn(rightCode);
      const result = handleEmailSignInCallback(
        callbackRequest("user@example.com"),
        handle,
      );
      await vi.advanceTimersByTimeAsync(REDIS_TIMEOUT_MS);
      const res = await result;
      expect(handle).toHaveBeenCalledOnce();
      expect(res.headers.get("location")).toBe(
        "https://app.example.com/dashboard",
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("a new code request does not wait on an unresponsive Redis", async () => {
    vi.useFakeTimers();
    try {
      mocks.redis.get.mockReturnValueOnce(new Promise<string>(() => {}));
      const done = prepareNewEmailSignInCode("user@example.com");
      await vi.advanceTimersByTimeAsync(REDIS_TIMEOUT_MS);
      await expect(done).resolves.toBeUndefined();
      expect(mocks.deleteMany).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("a new code request always deletes older codes", async () => {
    mocks.store.set(KEY, 2);
    await prepareNewEmailSignInCode(" User@Example.com,other.com");
    expect(mocks.deleteMany).toHaveBeenCalledWith({
      where: { identifier: "user@example.com" },
    });
    // An in-progress count is kept.
    expect(mocks.store.get(KEY)).toBe(2);
  });

  it("a new code request clears a lock", async () => {
    mocks.store.set(KEY, MAX_EMAIL_SIGNIN_FAILURES + 3);
    await prepareNewEmailSignInCode("user@example.com");
    expect(mocks.deleteMany).toHaveBeenCalledOnce();
    expect(mocks.store.has(KEY)).toBe(false);
  });

  it("a new code request for an invalid address does nothing", async () => {
    await prepareNewEmailSignInCode("not-an-email");
    expect(mocks.deleteMany).not.toHaveBeenCalled();
  });

  it("a new code request still deletes older codes if Redis is down", async () => {
    mocks.redis.get.mockRejectedValueOnce(new Error("down"));
    await prepareNewEmailSignInCode("user@example.com");
    expect(mocks.deleteMany).toHaveBeenCalledOnce();
  });
});
