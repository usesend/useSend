import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AdapterUser } from "next-auth/adapters";

const mocks = vi.hoisted(() => {
  const env = {
    ADMIN_EMAIL: undefined as string | undefined,
    FROM_EMAIL: "login@example.com",
    GITHUB_ID: "github-client-id",
    GITHUB_SECRET: "github-client-secret",
    GOOGLE_CLIENT_ID: "google-client-id",
    GOOGLE_CLIENT_SECRET: "google-client-secret",
    NEXT_PUBLIC_IS_CLOUD: true,
    NEXTAUTH_URL: "https://app.example.com/",
  };

  const baseCreateUser = vi.fn();
  const accountFindUnique = vi.fn();
  const userFindUnique = vi.fn();
  const userFindFirst = vi.fn();
  const inviteFindFirst = vi.fn();
  const transactionUserFindFirst = vi.fn();
  const transactionInviteFindFirst = vi.fn();
  const transactionUserCreate = vi.fn();
  const executeRaw = vi.fn();
  const transaction = vi.fn(async (callback) =>
    callback({
      $executeRaw: executeRaw,
      user: {
        findFirst: transactionUserFindFirst,
        create: transactionUserCreate,
      },
      teamInvite: {
        findFirst: transactionInviteFindFirst,
      },
    }),
  );

  return {
    env,
    resolveMx: vi.fn(),
    resolve4: vi.fn(),
    resolve6: vi.fn(),
    cancel: vi.fn(),
    increment: vi.fn(),
    deleteCodes: vi.fn(),
    randomInt: vi.fn(),
    warn: vi.fn(),
    updateMany: vi.fn(),
    deleteSessions: vi.fn(),
    getCookie: vi.fn(),
    baseCreateUser,
    accountFindUnique,
    userFindUnique,
    userFindFirst,
    inviteFindFirst,
    transactionUserFindFirst,
    transactionInviteFindFirst,
    transactionUserCreate,
    executeRaw,
    transaction,
  };
});

vi.mock("node:crypto", () => ({ randomInt: mocks.randomInt }));
vi.mock("node:dns/promises", () => ({
  Resolver: class {
    resolveMx = mocks.resolveMx;
    resolve4 = mocks.resolve4;
    resolve6 = mocks.resolve6;
    cancel = mocks.cancel;
  },
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: mocks.getCookie }),
}));

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("@auth/prisma-adapter", () => ({
  PrismaAdapter: vi.fn(() => ({ createUser: mocks.baseCreateUser })),
}));

vi.mock("next-auth/providers/github", () => ({
  default: vi.fn((options) => ({ id: "github", type: "oauth", options })),
}));

vi.mock("next-auth/providers/google", () => ({
  default: vi.fn((options) => ({ id: "google", options })),
}));

vi.mock("next-auth/providers/email", () => ({
  default: vi.fn((options) => ({ id: "email", type: "email", options })),
}));

vi.mock("~/server/db", () => ({
  db: {
    verificationToken: { deleteMany: mocks.deleteCodes },
    session: { deleteMany: mocks.deleteSessions },
    account: {
      findUnique: mocks.accountFindUnique,
    },
    user: {
      findUnique: mocks.userFindUnique,
      findFirst: mocks.userFindFirst,
      updateMany: mocks.updateMany,
    },
    teamInvite: {
      findFirst: mocks.inviteFindFirst,
    },
    $transaction: mocks.transaction,
  },
}));

vi.mock("~/server/redis", () => ({
  redisKey: (key: string) => `test:${key}`,
  getRedis: () => ({ eval: mocks.increment, get: async () => null }),
}));

vi.mock("~/server/logger/log", () => ({
  logger: { error: vi.fn(), warn: mocks.warn },
}));

vi.mock("~/server/mailer", () => ({
  sendSignUpEmail: vi.fn(),
}));

vi.mock("~/env", () => ({ env: mocks.env }));

import {
  authOptions,
  canRegisterSelfHostedUser,
  getProviders,
  SelfHostedRegistrationError,
} from "~/server/auth";

const newUser = {
  id: "new-user",
  name: "New User",
  email: "new@example.com",
  emailVerified: null,
  image: null,
  isBetaUser: false,
  isWaitlisted: false,
  isAdmin: false,
};

const newUserWithoutEmail = {
  ...newUser,
  email: null,
} as unknown as AdapterUser;

describe("authOptions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getCookie.mockReset();
    mocks.env.ADMIN_EMAIL = undefined;
    mocks.env.NEXT_PUBLIC_IS_CLOUD = true;
    mocks.accountFindUnique.mockResolvedValue(null);
    mocks.userFindUnique.mockResolvedValue(null);
    mocks.userFindFirst.mockResolvedValue(null);
    mocks.inviteFindFirst.mockResolvedValue(null);
    mocks.transactionUserFindFirst.mockResolvedValue(null);
    mocks.transactionInviteFindFirst.mockResolvedValue(null);
    mocks.transactionUserCreate.mockResolvedValue({ ...newUser, id: 1 });
  });

  it("configures the GitHub provider with an explicit issuer", () => {
    const githubProvider = authOptions.providers.find(
      (provider) => provider.id === "github",
    );

    expect(githubProvider).toMatchObject({
      id: "github",
      options: {
        clientId: "github-client-id",
        clientSecret: "github-client-secret",
        issuer: "https://github.com/login/oauth",
      },
    });
  });

  it("expires sign-in codes after 15 minutes", () => {
    const email = authOptions.providers.find((p) => p.type === "email");
    expect(email?.options.maxAge).toBe(15 * 60);
  });

  describe("email verification requests", () => {
    const signIn = authOptions.callbacks!.signIn!;
    const address = "new@usesend.com";
    const neutralUrl =
      "https://app.example.com/api/auth/verify-request?provider=email&type=email";
    const request = {
      user: { ...newUser, id: 1, email: address },
      account: {
        type: "email" as const,
        provider: "email",
        providerAccountId: address,
      },
      email: { verificationRequest: true },
    };

    beforeEach(() => {
      mocks.resolveMx.mockResolvedValue([
        { priority: 10, exchange: "mx.usesend.com" },
      ]);
      mocks.resolve4.mockResolvedValue([]);
      mocks.resolve6.mockResolvedValue([]);
      const counts = new Map<string, number>();
      mocks.increment.mockImplementation(
        async (_script, _keys, key, _ttl, limit) => {
          const count = (counts.get(key) ?? 0) + 1;
          counts.set(key, count);
          return limit === undefined ? count : Number(count > limit);
        },
      );
    });

    function requestFor(email: string) {
      return {
        ...request,
        user: { ...request.user, email },
        account: { ...request.account, providerAccountId: email },
      };
    }

    it("returns the normal verification URL without issuing a configured admin code", async () => {
      mocks.env.ADMIN_EMAIL = " New@UseSend.com ";
      await expect(signIn(request)).resolves.toBe(neutralUrl);
      expect(mocks.increment).not.toHaveBeenCalled();
      expect(mocks.deleteCodes).not.toHaveBeenCalled();
    });

    it.each([
      "user@euploading.com",
      "user@MAILINATOR.Com",
      "user@inbox.sub.euploading.com",
      "user@euploading.com.",
      "user@example.com",
      "user@EXAMPLE.ORG.",
      "user@mail.example。org",
      "user@example.net",
      "user@mail.example.org",
      "user@shop.example",
      "user@mail.test",
      "user@mail.invalid",
      "user@mail.localhost",
      "user@corp.local",
    ])("returns the normal URL before issuing a code for %s", async (email) => {
      await expect(signIn(requestFor(email))).resolves.toBe(neutralUrl);
      expect(mocks.resolveMx).not.toHaveBeenCalled();
      expect(mocks.userFindUnique).not.toHaveBeenCalled();
      expect(mocks.increment).not.toHaveBeenCalled();
      expect(mocks.deleteCodes).not.toHaveBeenCalled();
    });

    it("caches NXDOMAIN by domain without using the global quota", async () => {
      mocks.resolveMx.mockRejectedValueOnce({ code: "ENOTFOUND" });
      for (const email of ["one@Missing.com.", "two@missing.com"]) {
        await expect(signIn(requestFor(email))).resolves.toBe(neutralUrl);
      }
      expect(mocks.resolveMx).toHaveBeenCalledOnce();
      expect(mocks.resolve4).not.toHaveBeenCalled();
      expect(mocks.increment).toHaveBeenCalledTimes(2);
      expect(mocks.deleteCodes).not.toHaveBeenCalled();
    });

    it.each([
      ["example.edu", ""],
      ["null-mx.com", "."],
    ])(
      "declines Null MX for %s without an address fallback",
      async (domain, exchange) => {
        mocks.resolveMx.mockResolvedValueOnce([{ priority: 0, exchange }]);
        mocks.resolve4.mockResolvedValue(["192.0.2.1"]);
        await expect(signIn(requestFor(`user@${domain}`))).resolves.toBe(
          neutralUrl,
        );
        expect(mocks.resolveMx).toHaveBeenCalledWith(domain);
        expect(mocks.resolve4).not.toHaveBeenCalled();
        expect(mocks.resolve6).not.toHaveBeenCalled();
        expect(mocks.userFindUnique).not.toHaveBeenCalled();
        expect(mocks.deleteCodes).not.toHaveBeenCalled();
      },
    );

    it("declines a domain with no MX, A or AAAA", async () => {
      mocks.resolveMx.mockRejectedValueOnce({ code: "ENODATA" });
      mocks.resolve4.mockRejectedValueOnce({ code: "ENODATA" });
      mocks.resolve6.mockRejectedValueOnce({ code: "ENODATA" });
      await expect(signIn(requestFor("user@no-route.com"))).resolves.toBe(
        neutralUrl,
      );
      expect(mocks.deleteCodes).not.toHaveBeenCalled();
    });

    it.each([4, 6])("accepts an IPv%i-only implicit MX", async (family) => {
      mocks.resolveMx.mockResolvedValueOnce([]);
      if (family === 4) mocks.resolve4.mockResolvedValueOnce(["192.0.2.1"]);
      else mocks.resolve6.mockResolvedValueOnce(["2001:db8::1"]);
      await expect(signIn(requestFor(`user@ip${family}.com`))).resolves.toBe(
        true,
      );
    });

    it("fails open without caching transient DNS errors", async () => {
      const req = requestFor("user@temporary.com");
      mocks.resolveMx.mockRejectedValueOnce({ code: "ESERVFAIL" });
      await expect(signIn(req)).resolves.toBe(true);
      mocks.resolveMx.mockResolvedValueOnce([]);
      mocks.resolve6.mockRejectedValueOnce({ code: "ETIMEOUT" });
      await expect(signIn(req)).resolves.toBe(true);
      mocks.resolveMx.mockRejectedValueOnce({ code: "ENOTFOUND" });
      await expect(signIn(req)).resolves.toBe(neutralUrl);
    });

    it("cancels slow DNS and issues the code after 1.5 seconds", async () => {
      vi.useFakeTimers();
      try {
        mocks.resolveMx.mockImplementationOnce(
          () =>
            new Promise((_, reject) => {
              mocks.cancel.mockImplementationOnce(() =>
                reject({ code: "ECANCELLED" }),
              );
            }),
        );
        const result = signIn(requestFor("user@slow.com"));
        await vi.advanceTimersByTimeAsync(1500);
        expect(mocks.cancel).toHaveBeenCalledOnce();
        await expect(result).resolves.toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });

    it("rejects outstanding codes for the configured admin", async () => {
      mocks.env.ADMIN_EMAIL = address;
      await expect(signIn({ ...request, email: undefined })).resolves.toBe(
        false,
      );
    });

    it("still issues and accepts codes for other users", async () => {
      mocks.env.ADMIN_EMAIL = "admin@example.com";
      await expect(signIn(request)).resolves.toBe(true);
      expect(mocks.deleteCodes).toHaveBeenCalledOnce();
      await expect(signIn({ ...request, email: undefined })).resolves.toBe(
        true,
      );
    });

    it("keeps email sign-in available to the self-hosted configured admin", async () => {
      mocks.env.NEXT_PUBLIC_IS_CLOUD = false;
      mocks.env.ADMIN_EMAIL = address;
      mocks.userFindUnique.mockResolvedValue({ id: 1 });
      await expect(signIn(request)).resolves.toBe(true);
      expect(mocks.deleteCodes).toHaveBeenCalledOnce();
      await expect(signIn({ ...request, email: undefined })).resolves.toBe(
        true,
      );
    });

    it.each([
      "user@gmail.com",
      "user@my-euploading.com",
      "user@euploading.com.myexample.org",
      "user@contest.com",
    ])("allows a code for %s", async (email) => {
      await expect(signIn(requestFor(email))).resolves.toBe(true);
      expect(mocks.deleteCodes).toHaveBeenCalledOnce();
    });

    it.each(["github", "google"])(
      "allows verified %s sign-in with a listed domain",
      async (provider) => {
        const profile = { email: "user@euploading.com", email_verified: true };
        await expect(
          signIn({
            user: { ...request.user, email: profile.email },
            account: { provider, type: "oauth", providerAccountId: "123" },
            profile,
          }),
        ).resolves.toBe(true);
      },
    );

    it("allows the first invited request after five self-hosted rejections", async () => {
      mocks.env.NEXT_PUBLIC_IS_CLOUD = false;
      mocks.userFindFirst.mockResolvedValue({ id: 1 });
      for (let i = 0; i < 5; i++) {
        await expect(signIn(request)).resolves.toBe(false);
      }

      mocks.inviteFindFirst.mockResolvedValue({ id: "invite_1" });
      await expect(signIn(request)).resolves.toBe(true);
      expect(mocks.increment).toHaveBeenCalledTimes(2);
      expect(mocks.deleteCodes).toHaveBeenCalledOnce();
    });

    it("allows five requests, then returns NextAuth's normal URL without replacing the last code", async () => {
      for (let i = 0; i < 5; i++) {
        await expect(signIn(request)).resolves.toBe(true);
      }
      expect(mocks.increment).toHaveBeenCalledWith(
        expect.stringContaining("EXPIRE"),
        1,
        `test:auth-email-requests:${address}`,
        900,
      );

      await expect(signIn(request)).resolves.toBe(neutralUrl);
      expect(mocks.userFindUnique).toHaveBeenCalledTimes(5);
      expect(mocks.deleteCodes).toHaveBeenCalledTimes(5);
      await expect(signIn(requestFor("other@usesend.com"))).resolves.toBe(true);
    });

    it("shares the 30-code limit between new and unverified users only", async () => {
      for (let i = 0; i < 30; i++) {
        await expect(signIn(requestFor(`user${i}@quota.com`))).resolves.toBe(
          true,
        );
      }
      expect(mocks.resolveMx).toHaveBeenCalledOnce();
      expect(mocks.resolve4).not.toHaveBeenCalled();
      expect(mocks.resolve6).not.toHaveBeenCalled();
      mocks.userFindUnique.mockResolvedValueOnce({ emailVerified: null });
      await expect(signIn(request)).resolves.toBe(neutralUrl);
      expect(mocks.userFindUnique).toHaveBeenLastCalledWith({
        where: { email: address },
        select: { emailVerified: true },
      });
      expect(mocks.increment).toHaveBeenCalledWith(
        expect.any(String),
        1,
        "test:auth-email-global:unverified",
        600000,
        30,
        expect.any(String),
      );
      expect(mocks.warn).toHaveBeenCalledWith(
        { bucket: "unverified", limit: 30, windowMs: 600000 },
        "Global email sign-in limit exceeded",
      );
      expect(mocks.deleteCodes).toHaveBeenCalledTimes(30);

      mocks.userFindUnique.mockResolvedValueOnce({ emailVerified: new Date() });
      await expect(signIn(requestFor("member@usesend.com"))).resolves.toBe(
        true,
      );
    });

    it("gives verified users an independent 100-code limit", async () => {
      mocks.userFindUnique.mockResolvedValue({ emailVerified: new Date() });
      for (let i = 0; i < 100; i++) {
        await expect(
          signIn(requestFor(`member${i}@usesend.com`)),
        ).resolves.toBe(true);
      }
      await expect(signIn(request)).resolves.toBe(neutralUrl);
      expect(mocks.deleteCodes).toHaveBeenCalledTimes(100);
      expect(mocks.warn).toHaveBeenCalledWith(
        { bucket: "verified", limit: 100, windowMs: 600000 },
        "Global email sign-in limit exceeded",
      );

      mocks.userFindUnique.mockResolvedValueOnce(null);
      await expect(signIn(requestFor("first@usesend.com"))).resolves.toBe(true);
    });

    it("fails open if the global Redis counter is unavailable", async () => {
      mocks.increment
        .mockResolvedValueOnce(1)
        .mockRejectedValueOnce(new Error("unavailable"));
      await expect(signIn(request)).resolves.toBe(true);
      expect(mocks.deleteCodes).toHaveBeenCalledOnce();
    });

    it("fails open on Redis errors", async () => {
      mocks.increment.mockRejectedValueOnce(new Error("unavailable"));
      await expect(signIn(request)).resolves.toBe(true);
      expect(mocks.deleteCodes).toHaveBeenCalledOnce();
    });

    it("does not count code redemption as a new request", async () => {
      await expect(signIn({ ...request, email: undefined })).resolves.toBe(
        true,
      );
      expect(mocks.increment).not.toHaveBeenCalled();
      expect(mocks.deleteCodes).not.toHaveBeenCalled();
    });
  });

  it("samples the full eight-character base-36 code space uniformly with crypto", async () => {
    const email = authOptions.providers.find((p) => p.type === "email");
    const generate = email?.options.generateVerificationToken;
    if (!generate) throw new Error("Missing email code generator");

    // Exercise every symbol at every position without a flaky statistical test.
    for (const digit of "0123456789abcdefghijklmnopqrstuvwxyz") {
      const expected = digit.repeat(8);
      mocks.randomInt.mockReturnValueOnce(parseInt(expected, 36));
      const code = await generate();
      expect(mocks.randomInt).toHaveBeenLastCalledWith(36 ** 8);
      expect(code).toMatch(/^[a-z0-9]{8}$/);
      expect(code).toBe(expected);
    }
  });

  describe("OAuth sign-in", () => {
    const signIn = authOptions.callbacks!.signIn!;
    const user = { ...newUser, id: 1 };
    const google = {
      type: "oauth" as const,
      provider: "google",
      providerAccountId: "google-user-id",
    };
    const github = {
      type: "oauth" as const,
      provider: "github",
      providerAccountId: "github-user-id",
      access_token: "test-token",
    };
    const fetchEmails = vi.fn();

    async function githubProfile() {
      const provider = authOptions.providers.find((p) => p.id === "github");
      const userinfo = provider?.type === "oauth" && provider.options?.userinfo;
      if (!userinfo || typeof userinfo === "string" || !userinfo.request) {
        throw new Error("Missing GitHub profile callback");
      }
      return userinfo.request({
        client: {
          userinfo: async () => ({ id: 123, email: "public@example.com" }),
        },
        tokens: { access_token: github.access_token },
      } as unknown as Parameters<typeof userinfo.request>[0]);
    }

    beforeEach(() => {
      vi.stubGlobal("fetch", fetchEmails);
      mocks.env.ADMIN_EMAIL = user.email;
      mocks.userFindUnique.mockResolvedValue({ id: user.id });
    });

    afterEach(() => vi.unstubAllGlobals());

    it("allows the admin to link a verified Google address", async () => {
      const profile = { email: "New@Example.com", email_verified: true };
      await expect(signIn({ user, account: google, profile })).resolves.toBe(
        true,
      );
    });

    it.each([
      { email: user.email, email_verified: false },
      { email: user.email, email_verified: "true" },
      { email: user.email },
      { email: "other@example.com", email_verified: true },
    ])(
      "declines Google linking without a verified match: %j",
      async (profile) => {
        await expect(signIn({ user, account: google, profile })).resolves.toBe(
          false,
        );
      },
    );

    it("prefers the verified primary GitHub address over the public and first addresses", async () => {
      fetchEmails.mockResolvedValueOnce(
        Response.json([
          { email: "other@example.com", verified: true, primary: false },
          { email: "New@Example.com", verified: true, primary: true },
        ]),
      );
      const profile = await githubProfile();
      expect(profile.email).toBe("New@Example.com");
      await expect(signIn({ user, account: github, profile })).resolves.toBe(
        true,
      );
      expect(fetchEmails).toHaveBeenCalledWith(
        "https://api.github.com/user/emails?per_page=100",
        expect.objectContaining({
          headers: { Authorization: "Bearer test-token" },
        }),
      );
    });

    it("uses the first verified GitHub address instead of an unverified primary", async () => {
      fetchEmails.mockResolvedValueOnce(
        Response.json([
          { email: user.email, verified: false, primary: true },
          { email: "other@example.com", verified: true },
          { email: "last@example.com", verified: true },
        ]),
      );
      const profile = await githubProfile();
      expect(profile.email).toBe("other@example.com");
      await expect(signIn({ user, account: github, profile })).resolves.toBe(
        false,
      );
      await expect(
        signIn({
          user: { ...user, email: profile.email },
          account: github,
          profile,
        }),
      ).resolves.toBe(true);
    });

    it("declines GitHub linking without a verified address", async () => {
      fetchEmails.mockResolvedValueOnce(
        Response.json([{ email: user.email, verified: false, primary: true }]),
      );
      const profile = await githubProfile();
      expect(profile.email).toBeUndefined();
      await expect(signIn({ user, account: github, profile })).resolves.toBe(
        false,
      );
    });

    it("declines GitHub linking when verification is unavailable", async () => {
      fetchEmails.mockRejectedValueOnce(new Error("unavailable"));
      const profile = await githubProfile();
      await expect(signIn({ user, account: github, profile })).resolves.toBe(
        false,
      );
    });

    it.each([google, github])(
      "allows a previously linked $provider account without a current email",
      async (account) => {
        mocks.accountFindUnique.mockResolvedValue({ userId: user.id });
        await expect(
          signIn({ user: { ...user, email: null }, account }),
        ).resolves.toBe(true);
        expect(mocks.accountFindUnique).toHaveBeenCalledWith({
          where: {
            provider_providerAccountId: {
              provider: account.provider,
              providerAccountId: account.providerAccountId,
            },
          },
          select: { userId: true },
        });
        expect(fetchEmails).not.toHaveBeenCalled();
        expect(mocks.updateMany).not.toHaveBeenCalled();
        expect(mocks.userFindFirst).not.toHaveBeenCalled();
      },
    );

    it("records matching provider proof on the next login for a legacy OAuth user", async () => {
      mocks.accountFindUnique.mockResolvedValue({ userId: user.id });
      const profile = { email: user.email, email_verified: true };
      await expect(signIn({ user, account: google, profile })).resolves.toBe(
        true,
      );
      expect(mocks.updateMany).toHaveBeenCalledWith({
        where: { id: user.id, email: user.email, emailVerified: null },
        data: { emailVerified: expect.any(Date) },
      });
    });

    it("revokes previous sessions and records verification only when the linked email matches", async () => {
      const link = authOptions.events!.linkAccount!;
      await link({
        user,
        account: github,
        profile: { ...user, email: "other@example.com" },
      });
      expect(mocks.warn).toHaveBeenCalledWith(
        { userId: user.id, provider: "github" },
        "OAuth account linked",
      );
      expect(mocks.updateMany).not.toHaveBeenCalled();
      expect(mocks.deleteSessions).toHaveBeenCalledWith({
        where: { userId: user.id },
      });
      mocks.getCookie.mockReturnValueOnce({ value: "current" });
      await link({ user, account: google, profile: user });
      expect(mocks.deleteSessions).toHaveBeenLastCalledWith({
        where: { userId: user.id, sessionToken: { not: "current" } },
      });
      expect(mocks.updateMany).toHaveBeenCalledWith({
        where: { id: user.id, email: user.email, emailVerified: null },
        data: { emailVerified: expect.any(Date) },
      });
    });

    it("keeps GitHub's default profile fetch on self-hosted", () => {
      mocks.env.NEXT_PUBLIC_IS_CLOUD = false;
      const provider = getProviders().find((p) => p.id === "github");
      expect(provider?.type).toBe("oauth");
      expect(provider?.options).not.toHaveProperty("userinfo");
    });

    it.each([google, github])(
      "keeps self-hosted $provider linking and sessions unchanged",
      async (account) => {
        mocks.env.NEXT_PUBLIC_IS_CLOUD = false;
        const profile = { email: user.email, email_verified: false };
        await expect(signIn({ user, account, profile })).resolves.toBe(true);
        await authOptions.events!.linkAccount!({
          user,
          account,
          profile: user,
        });
        expect(mocks.deleteSessions).not.toHaveBeenCalled();
        expect(mocks.updateMany).not.toHaveBeenCalled();
        expect(mocks.warn).not.toHaveBeenCalled();
      },
    );

    it("allows an existing self-hosted OAuth account without an email or invite", async () => {
      mocks.env.NEXT_PUBLIC_IS_CLOUD = false;
      mocks.accountFindUnique.mockResolvedValue({ userId: user.id });
      await expect(canRegisterSelfHostedUser(null, github)).resolves.toBe(true);
      expect(mocks.userFindFirst).not.toHaveBeenCalled();
    });

    it("still checks self-hosted invites for new verified identities", async () => {
      mocks.env.NEXT_PUBLIC_IS_CLOUD = false;
      mocks.userFindUnique.mockResolvedValue(null);
      mocks.userFindFirst.mockResolvedValue({ id: 2 });
      const profile = { email: user.email, email_verified: true };
      await expect(signIn({ user, account: google, profile })).resolves.toBe(
        false,
      );
    });
  });

  describe("self-hosted registration policy", () => {
    beforeEach(() => {
      mocks.env.NEXT_PUBLIC_IS_CLOUD = false;
    });

    it("allows the first user without an invite", async () => {
      await expect(
        canRegisterSelfHostedUser("first@example.com"),
      ).resolves.toBe(true);

      expect(mocks.inviteFindFirst).not.toHaveBeenCalled();
    });

    it("allows an existing user to sign in without an invite", async () => {
      mocks.userFindUnique.mockResolvedValue({ id: 1 });

      await expect(
        canRegisterSelfHostedUser("existing@example.com"),
      ).resolves.toBe(true);

      expect(mocks.userFindFirst).not.toHaveBeenCalled();
      expect(mocks.inviteFindFirst).not.toHaveBeenCalled();
    });

    it("allows a new user with a matching invite", async () => {
      mocks.userFindFirst.mockResolvedValue({ id: 1 });
      mocks.inviteFindFirst.mockResolvedValue({ id: "invite_1" });

      await expect(
        canRegisterSelfHostedUser("invited@example.com"),
      ).resolves.toBe(true);

      expect(mocks.inviteFindFirst).toHaveBeenCalledWith({
        where: { email: "invited@example.com" },
        select: { id: true },
      });
    });

    it("rejects a new user without a matching invite", async () => {
      mocks.userFindFirst.mockResolvedValue({ id: 1 });

      await expect(
        canRegisterSelfHostedUser("random@example.com"),
      ).resolves.toBe(false);
    });

    it("allows the first account when the provider returns no email", async () => {
      await expect(canRegisterSelfHostedUser(null)).resolves.toBe(true);
      expect(mocks.userFindUnique).not.toHaveBeenCalled();
    });

    it("rejects a later account when the provider returns no email", async () => {
      mocks.userFindFirst.mockResolvedValue({ id: 1 });

      await expect(canRegisterSelfHostedUser(null)).resolves.toBe(false);
      expect(mocks.inviteFindFirst).not.toHaveBeenCalled();
    });
  });

  describe("session admin flag", () => {
    const sessionCallback = authOptions.callbacks!.session!;

    async function getIsAdmin(user: {
      id: number;
      email: string;
      emailVerified?: Date | null;
    }) {
      const session: any = await sessionCallback({
        session: { user: {}, expires: "" },
        user: { ...newUser, emailVerified: new Date(), ...user },
      } as any);

      return session.user.isAdmin;
    }

    it("requires verification for cloud admins only", async () => {
      const owner = { id: 1, email: "owner@example.com" };
      mocks.env.ADMIN_EMAIL = owner.email;
      await expect(getIsAdmin({ ...owner, emailVerified: null })).resolves.toBe(
        false,
      );
      await expect(getIsAdmin(owner)).resolves.toBe(true);
      mocks.env.NEXT_PUBLIC_IS_CLOUD = false;
      await expect(getIsAdmin({ ...owner, emailVerified: null })).resolves.toBe(
        true,
      );
      mocks.env.ADMIN_EMAIL = undefined;
      mocks.userFindFirst.mockResolvedValue({ id: 1 });
      await expect(getIsAdmin({ ...owner, emailVerified: null })).resolves.toBe(
        true,
      );
    });

    it("marks the first self-hosted user as admin", async () => {
      mocks.env.NEXT_PUBLIC_IS_CLOUD = false;
      mocks.userFindFirst.mockResolvedValue({ id: 1 });

      await expect(
        getIsAdmin({ id: 1, email: "owner@example.com" }),
      ).resolves.toBe(true);
      await expect(
        getIsAdmin({ id: 2, email: "member@example.com" }),
      ).resolves.toBe(false);
    });

    it("does not mark cloud users as admin without ADMIN_EMAIL", async () => {
      mocks.env.NEXT_PUBLIC_IS_CLOUD = true;
      mocks.userFindFirst.mockResolvedValue({ id: 1 });

      await expect(
        getIsAdmin({ id: 1, email: "owner@example.com" }),
      ).resolves.toBe(false);
    });
  });

  describe("adapter user creation", () => {
    const createUser = authOptions.adapter?.createUser;

    if (!createUser) {
      throw new Error("Expected the auth adapter to support user creation");
    }

    it("creates invited cloud users without waitlisting them", async () => {
      mocks.inviteFindFirst.mockResolvedValue({ id: "invite_1" });
      mocks.baseCreateUser.mockResolvedValue({ ...newUser, id: 1 });

      await createUser(newUser);

      expect(mocks.inviteFindFirst).toHaveBeenCalledWith({
        where: { email: newUser.email },
        select: { id: true },
      });
      expect(mocks.baseCreateUser).toHaveBeenCalledWith({
        ...newUser,
        isBetaUser: true,
        isWaitlisted: false,
      });
      expect(mocks.transaction).not.toHaveBeenCalled();
    });

    it("atomically creates the first self-hosted user", async () => {
      mocks.env.NEXT_PUBLIC_IS_CLOUD = false;

      await expect(createUser(newUser)).resolves.toMatchObject({
        id: 1,
        email: newUser.email,
      });

      expect(mocks.transaction).toHaveBeenCalledOnce();
      expect(mocks.executeRaw).toHaveBeenCalledOnce();
      expect(mocks.executeRaw.mock.invocationCallOrder[0]!).toBeLessThan(
        mocks.transactionUserFindFirst.mock.invocationCallOrder[0]!,
      );
      expect(mocks.transactionInviteFindFirst).not.toHaveBeenCalled();
      expect(mocks.transactionUserCreate).toHaveBeenCalledWith({
        data: {
          name: newUser.name,
          email: newUser.email,
          emailVerified: newUser.emailVerified,
          image: newUser.image,
        },
      });
    });

    it("atomically creates the first self-hosted user without an email", async () => {
      mocks.env.NEXT_PUBLIC_IS_CLOUD = false;
      mocks.transactionUserCreate.mockResolvedValueOnce({
        ...newUserWithoutEmail,
        id: 1,
      });

      await expect(createUser(newUserWithoutEmail)).resolves.toMatchObject({
        id: 1,
        email: null,
      });

      expect(mocks.transactionInviteFindFirst).not.toHaveBeenCalled();
      expect(mocks.transactionUserCreate).toHaveBeenCalledWith({
        data: {
          name: newUser.name,
          email: null,
          emailVerified: newUser.emailVerified,
          image: newUser.image,
        },
      });
    });

    it("atomically creates an invited self-hosted user", async () => {
      mocks.env.NEXT_PUBLIC_IS_CLOUD = false;
      mocks.transactionUserFindFirst.mockResolvedValue({ id: 1 });
      mocks.transactionInviteFindFirst.mockResolvedValue({ id: "invite_1" });

      await expect(createUser(newUser)).resolves.toMatchObject({
        id: 1,
        email: newUser.email,
      });

      expect(mocks.transactionInviteFindFirst).toHaveBeenCalledWith({
        where: { email: newUser.email },
        select: { id: true },
      });
      expect(mocks.transactionUserCreate).toHaveBeenCalledWith({
        data: {
          name: newUser.name,
          email: newUser.email,
          emailVerified: newUser.emailVerified,
          image: newUser.image,
        },
      });
    });

    it("does not create an uninvited self-hosted user", async () => {
      mocks.env.NEXT_PUBLIC_IS_CLOUD = false;
      mocks.transactionUserFindFirst.mockResolvedValue({ id: 1 });

      await expect(createUser(newUser)).rejects.toBeInstanceOf(
        SelfHostedRegistrationError,
      );

      expect(mocks.transactionUserCreate).not.toHaveBeenCalled();
    });

    it("does not create a later self-hosted user without an email", async () => {
      mocks.env.NEXT_PUBLIC_IS_CLOUD = false;
      mocks.transactionUserFindFirst.mockResolvedValue({ id: 1 });

      await expect(createUser(newUserWithoutEmail)).rejects.toBeInstanceOf(
        SelfHostedRegistrationError,
      );

      expect(mocks.transaction).toHaveBeenCalledOnce();
      expect(mocks.transactionUserCreate).not.toHaveBeenCalled();
    });
  });
});
