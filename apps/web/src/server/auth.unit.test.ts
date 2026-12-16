import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AdapterUser } from "next-auth/adapters";

const mocks = vi.hoisted(() => {
  const env = {
    FROM_EMAIL: "login@example.com",
    GITHUB_ID: "github-client-id",
    GITHUB_SECRET: "github-client-secret",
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
    increment: vi.fn(),
    deleteCodes: vi.fn(),
    randomInt: vi.fn(),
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

vi.mock("next-auth", () => ({
  getServerSession: vi.fn(),
}));

vi.mock("@auth/prisma-adapter", () => ({
  PrismaAdapter: vi.fn(() => ({ createUser: mocks.baseCreateUser })),
}));

vi.mock("next-auth/providers/github", () => ({
  default: vi.fn((options) => ({ id: "github", options })),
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
    account: {
      findUnique: mocks.accountFindUnique,
    },
    user: {
      findUnique: mocks.userFindUnique,
      findFirst: mocks.userFindFirst,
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
  logger: { error: vi.fn() },
}));

vi.mock("~/server/mailer", () => ({
  sendSignUpEmail: vi.fn(),
}));

vi.mock("~/env", () => ({ env: mocks.env }));

import {
  authOptions,
  canRegisterSelfHostedUser,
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
    const request = {
      user: { ...newUser, id: 1 },
      account: {
        type: "email" as const,
        provider: "email",
        providerAccountId: newUser.email,
      },
      email: { verificationRequest: true },
    };

    beforeEach(() => {
      const counts = new Map<string, number>();
      mocks.increment.mockImplementation(async (_script, _keys, key) => {
        const count = (counts.get(key) ?? 0) + 1;
        counts.set(key, count);
        return count;
      });
    });

    function requestFor(email: string) {
      return {
        ...request,
        user: { ...request.user, email },
        account: { ...request.account, providerAccountId: email },
      };
    }

    it.each([
      "user@euploading.com",
      "user@MAILINATOR.Com",
      "user@inbox.sub.euploading.com",
      "user@euploading.com.",
    ])("returns the normal URL before issuing a code for %s", async (email) => {
      await expect(signIn(requestFor(email))).resolves.toBe(
        "https://app.example.com/api/auth/verify-request?provider=email&type=email",
      );
      expect(mocks.increment).not.toHaveBeenCalled();
      expect(mocks.deleteCodes).not.toHaveBeenCalled();
    });

    it.each([
      "user@gmail.com",
      "user@my-euploading.com",
      "user@euploading.com.example.org",
    ])("allows a code for %s", async (email) => {
      await expect(signIn(requestFor(email))).resolves.toBe(true);
      expect(mocks.deleteCodes).toHaveBeenCalledOnce();
    });

    it.each(["github", "google"])(
      "allows %s sign-in with a listed domain",
      async (provider) => {
        await expect(
          signIn({
            user: { ...request.user, email: "user@euploading.com" },
            account: { provider, type: "oauth", providerAccountId: "123" },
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
      expect(mocks.increment).toHaveBeenCalledOnce();
      expect(mocks.deleteCodes).toHaveBeenCalledOnce();
    });

    it("allows five requests, then returns NextAuth's normal URL without replacing the last code", async () => {
      for (let i = 0; i < 5; i++) {
        await expect(signIn(request)).resolves.toBe(true);
      }
      expect(mocks.increment).toHaveBeenCalledWith(
        expect.stringContaining("EXPIRE"),
        1,
        "test:auth-email-requests:new@example.com",
        900,
      );

      await expect(signIn(request)).resolves.toBe(
        "https://app.example.com/api/auth/verify-request?provider=email&type=email",
      );
      expect(mocks.deleteCodes).toHaveBeenCalledTimes(5);
      await expect(signIn(requestFor("other@example.com"))).resolves.toBe(true);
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

    it("allows an existing OAuth account to sign in without an email", async () => {
      mocks.accountFindUnique.mockResolvedValue({ id: "account_1" });

      await expect(
        canRegisterSelfHostedUser(null, {
          provider: "github",
          providerAccountId: "github-user-id",
          type: "oauth",
        }),
      ).resolves.toBe(true);

      expect(mocks.accountFindUnique).toHaveBeenCalledWith({
        where: {
          provider_providerAccountId: {
            provider: "github",
            providerAccountId: "github-user-id",
          },
        },
        select: { id: true },
      });
      expect(mocks.userFindFirst).not.toHaveBeenCalled();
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

    async function getIsAdmin(user: { id: number; email: string }) {
      const session: any = await sessionCallback({
        session: { user: {}, expires: "" },
        user: { ...newUser, ...user },
      } as any);

      return session.user.isAdmin;
    }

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

    it("keeps cloud user creation unchanged", async () => {
      mocks.baseCreateUser.mockResolvedValue({ ...newUser, id: 1 });

      await createUser(newUser);

      expect(mocks.baseCreateUser).toHaveBeenCalledWith(newUser);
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
