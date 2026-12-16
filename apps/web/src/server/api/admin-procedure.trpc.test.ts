import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockEnv, mockDb, mockLogger } = vi.hoisted(() => ({
  mockEnv: {
    NEXT_PUBLIC_IS_CLOUD: true,
    ADMIN_EMAIL: undefined as string | undefined,
  },
  mockDb: {
    user: {
      findFirst: vi.fn(),
    },
  },
  mockLogger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("~/env", () => ({ env: mockEnv }));

vi.mock("~/server/logger/log", () => ({ logger: mockLogger }));

vi.mock("~/server/db", () => ({
  db: mockDb,
}));

vi.mock("~/server/auth", () => ({
  getServerAuthSession: vi.fn(),
}));

import {
  adminProcedure,
  createCallerFactory,
  createTRPCRouter,
} from "~/server/api/trpc";

const testRouter = createTRPCRouter({
  adminPing: adminProcedure.query(({ ctx }) => ({
    userId: ctx.session.user.id,
  })),
});

const createCaller = createCallerFactory(testRouter);

function getContext(user: { id: number; email: string; emailVerified?: boolean }) {
  return {
    db: mockDb,
    headers: new Headers(),
    session: {
      user: {
        emailVerified: true,
        ...user,
        isWaitlisted: false,
        isAdmin: false,
        isBetaUser: true,
      },
    },
  } as any;
}

const owner = { id: 1, email: "owner@example.com" };
const member = { id: 2, email: "member@example.com" };

describe("adminProcedure", () => {
  beforeEach(() => {
    mockEnv.NEXT_PUBLIC_IS_CLOUD = true;
    mockEnv.ADMIN_EMAIL = undefined;
    mockDb.user.findFirst.mockReset();
    mockDb.user.findFirst.mockResolvedValue({ id: owner.id });
  });

  it("rejects non-admin users on cloud", async () => {
    mockEnv.ADMIN_EMAIL = "admin@example.com";

    await expect(
      createCaller(getContext(owner)).adminPing(),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("rejects everyone on cloud when ADMIN_EMAIL is unset", async () => {
    await expect(
      createCaller(getContext(owner)).adminPing(),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(mockDb.user.findFirst).not.toHaveBeenCalled();
  });

  it("rejects an unverified ADMIN_EMAIL user", async () => {
    mockEnv.ADMIN_EMAIL = owner.email;
    await expect(
      createCaller(getContext({ ...owner, emailVerified: false })).adminPing(),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("allows the ADMIN_EMAIL user on cloud", async () => {
    mockEnv.ADMIN_EMAIL = "admin@example.com";

    await expect(
      createCaller(
        getContext({ id: 3, email: "admin@example.com" }),
      ).adminPing(),
    ).resolves.toEqual({ userId: 3 });
  });

  describe("self-hosted", () => {
    beforeEach(() => {
      mockEnv.NEXT_PUBLIC_IS_CLOUD = false;
    });

    it("rejects users other than the instance owner", async () => {
      await expect(
        createCaller(getContext(member)).adminPing(),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    });

    it("allows the first registered user when ADMIN_EMAIL is unset", async () => {
      await expect(
        createCaller(getContext(owner)).adminPing(),
      ).resolves.toEqual({ userId: owner.id });
      expect(mockDb.user.findFirst).toHaveBeenCalledWith({
        orderBy: { id: "asc" },
        select: { id: true },
      });
    });

    it("only allows the ADMIN_EMAIL user when it is set", async () => {
      mockEnv.ADMIN_EMAIL = member.email;
      mockDb.user.findFirst.mockImplementation(async (args: any) =>
        args?.where?.email === member.email ? { id: member.id } : { id: owner.id },
      );

      await expect(
        createCaller(getContext(owner)).adminPing(),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      mockDb.user.findFirst.mockClear();
      await expect(
        createCaller(getContext(member)).adminPing(),
      ).resolves.toEqual({ userId: member.id });
      expect(mockDb.user.findFirst).not.toHaveBeenCalled();
    });

    it("keeps the first registered user as admin when ADMIN_EMAIL matches no account", async () => {
      mockEnv.ADMIN_EMAIL = "Typo@Example.com";
      mockDb.user.findFirst.mockImplementation(async (args: any) =>
        args?.where?.email ? null : { id: owner.id },
      );

      await expect(
        createCaller(getContext(owner)).adminPing(),
      ).resolves.toEqual({ userId: owner.id });
      await expect(
        createCaller(getContext(member)).adminPing(),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      expect(mockLogger.warn).toHaveBeenCalled();
    });
  });
});
