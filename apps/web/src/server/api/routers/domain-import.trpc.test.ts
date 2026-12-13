import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCallerFactory } from "~/server/api/trpc";
import { domainRouter } from "~/server/api/routers/domain";

const { mockDb, mockIsPlatformAdmin, mockIsSelfHosted, mockCreateDomain } =
  vi.hoisted(() => ({
    mockDb: { teamUser: { findFirst: vi.fn() } },
    mockIsPlatformAdmin: vi.fn(),
    mockIsSelfHosted: vi.fn(),
    mockCreateDomain: vi.fn(),
  }));

vi.mock("~/server/db", () => ({ db: mockDb }));
vi.mock("~/server/auth", () => ({ getServerAuthSession: vi.fn() }));
vi.mock("~/server/platform-admin", () => ({
  isPlatformAdmin: mockIsPlatformAdmin,
}));
vi.mock("~/utils/common", () => ({ isSelfHosted: mockIsSelfHosted }));
vi.mock("~/server/service/domain-service", () => ({
  createDomain: mockCreateDomain,
}));
vi.mock("~/server/service/email-service", () => ({ sendEmail: vi.fn() }));
vi.mock("~/server/service/ses-settings-service", () => ({
  SesSettingsService: {},
}));

const createCaller = createCallerFactory(domainRouter);
const input = {
  region: "eu-central-1",
  name: "example.com",
  importExisting: true,
};

function getCaller(sesTenantId: string | null = null) {
  mockDb.teamUser.findFirst.mockResolvedValue({
    role: "ADMIN",
    team: { id: 10, sesTenantId },
  });
  return createCaller({
    db: mockDb,
    headers: new Headers(),
    session: {
      user: {
        id: 42,
        email: "owner@example.com",
        isWaitlisted: false,
        isAdmin: true,
      },
    },
  } as any);
}

describe("domainRouter SES identity import", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsPlatformAdmin.mockResolvedValue(true);
    mockIsSelfHosted.mockReturnValue(true);
  });

  it("lets a self-hosted platform admin import into the current team", async () => {
    const caller = getCaller();
    await expect(caller.canImportExistingIdentity()).resolves.toBe(true);
    await caller.createDomain(input);
    expect(mockCreateDomain).toHaveBeenCalledWith(
      10,
      input.name,
      input.region,
      undefined,
      true,
    );
  });

  it.each([
    { scope: "cloud", selfHosted: false, admin: true, tenant: null },
    { scope: "team admin only", selfHosted: true, admin: false, tenant: null },
    { scope: "SES tenant", selfHosted: true, admin: true, tenant: "tenant_10" },
  ])(
    "hides and rejects imports for $scope",
    async ({ selfHosted, admin, tenant }) => {
      mockIsSelfHosted.mockReturnValue(selfHosted);
      mockIsPlatformAdmin.mockResolvedValue(admin);
      const caller = getCaller(tenant);
      await expect(caller.canImportExistingIdentity()).resolves.toBe(false);
      await expect(caller.createDomain(input)).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect(mockCreateDomain).not.toHaveBeenCalled();
    },
  );
});
