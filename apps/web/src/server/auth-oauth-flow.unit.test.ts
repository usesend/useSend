import NextAuth from "next-auth";
import type { Session } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { authOptions } from "~/server/auth";

const db = vi.hoisted(() => ({
  account: { findUnique: vi.fn(), create: vi.fn() },
  user: {
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    updateMany: vi.fn(),
  },
  teamInvite: { findFirst: vi.fn(), findMany: vi.fn() },
  session: { create: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn() },
}));

vi.mock("~/server/db", () => ({ db }));
vi.mock("~/server/redis", () => ({}));
vi.mock("~/server/mailer", () => ({}));
vi.mock("~/server/logger/log", () => ({ logger: { warn: vi.fn() } }));
vi.mock("next/headers", () => ({ cookies: async () => new Map() }));
vi.mock("~/env", () => ({
  env: {
    NEXT_PUBLIC_IS_CLOUD: true,
    NODE_ENV: "production",
    GOOGLE_CLIENT_ID: "test-client",
    GOOGLE_CLIENT_SECRET: "test-secret",
  },
}));

const email = "member@example.com";

// Run NextAuth's real account lookup, linking events and session handling.
// Only the provider's network exchange and database are local test doubles.
function googleHandler() {
  const google = authOptions.providers.find((p) => p.id === "google");
  if (google?.type !== "oauth") throw new Error("Expected Google provider");
  return NextAuth({
    ...authOptions,
    secret: "unit-test-only",
    useSecureCookies: false,
    session: { generateSessionToken: () => "current" },
    providers: [
      {
        ...google,
        wellKnown: undefined,
        checks: ["none"],
        token: { request: async () => ({ tokens: {} }) },
        userinfo: {
          request: async () => ({
            sub: "google-id",
            email,
            email_verified: true,
          }),
        },
      },
    ],
  });
}

async function signInWithGoogle(existing: boolean) {
  const user = { id: 42, email, isBetaUser: existing, isWaitlisted: false };
  const sessions = new Map<string, Omit<Session, "id">>();
  if (existing) {
    sessions.set("previous", {
      userId: user.id,
      sessionToken: "previous",
      expires: new Date(Date.now() + 60000),
    });
  }
  db.user.findUnique.mockResolvedValue(existing ? user : null);
  db.user.create.mockImplementation(({ data }) => Object.assign(user, data));
  db.user.update.mockImplementation(({ data }) => Object.assign(user, data));
  db.user.updateMany.mockImplementation(({ data }) =>
    Object.assign(user, data),
  );
  db.session.deleteMany.mockImplementation(({ where }) => {
    for (const [token, session] of sessions) {
      if (
        session.userId === where.userId &&
        token !== where.sessionToken?.not
      ) {
        sessions.delete(token);
      }
    }
  });
  db.session.create.mockImplementation(({ data }) => {
    sessions.set(data.sessionToken, data);
    return data;
  });
  db.session.findUnique.mockImplementation(({ where }) => {
    const session = sessions.get(where.sessionToken);
    return session ? { ...session, user } : null;
  });

  const handler = googleHandler();
  const res = {
    status: vi.fn().mockReturnThis(),
    getHeader: vi.fn(),
    setHeader: vi.fn().mockReturnThis(),
    end: vi.fn(),
    send: vi.fn(),
  };
  await handler(
    {
      method: "GET",
      headers: {},
      cookies: {},
      query: { nextauth: ["callback", "google"], code: "test" },
    },
    res,
  );
  expect(db.account.create).toHaveBeenCalledWith({
    data: expect.objectContaining({ userId: user.id, provider: "google" }),
  });
  expect(res.setHeader).toHaveBeenCalledWith(
    "Set-Cookie",
    expect.arrayContaining([
      expect.stringContaining("next-auth.session-token=current;"),
    ]),
  );
  expect([...sessions.keys()]).toEqual(["current"]);
  await handler(
    {
      method: "GET",
      headers: {},
      cookies: { "next-auth.session-token": "current" },
      query: { nextauth: ["session"] },
    },
    res,
  );
  return res.send.mock.calls[0]?.[0]?.user;
}

describe("cloud Google callback", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    db.account.findUnique.mockResolvedValue(null);
    db.teamInvite.findMany.mockResolvedValue([]);
    db.teamInvite.findFirst.mockResolvedValue(null);
  });

  it("keeps an active user off the waitlist and replaces their previous sessions when linking", async () => {
    await expect(signInWithGoogle(true)).resolves.toMatchObject({
      id: 42,
      isWaitlisted: false,
      isBetaUser: true,
      emailVerified: true,
    });
    expect(db.user.create).not.toHaveBeenCalled();
  });

  it("waitlists a new user without an invitation", async () => {
    await expect(signInWithGoogle(false)).resolves.toMatchObject({
      id: 42,
      isWaitlisted: true,
      isBetaUser: true,
      emailVerified: true,
    });
    expect(db.user.create).toHaveBeenCalledOnce();
  });
});
