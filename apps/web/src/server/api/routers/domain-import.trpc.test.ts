import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockDb,
  mockIsPlatformAdmin,
  mockIsSelfHosted,
  mockListImportable,
  mockImportIdentities,
} = vi.hoisted(() => ({
  mockDb: {
    teamUser: {
      findFirst: vi.fn(),
    },
  },
  mockIsPlatformAdmin: vi.fn(),
  mockIsSelfHosted: vi.fn(),
  mockListImportable: vi.fn(),
  mockImportIdentities: vi.fn(),
}));

vi.mock("~/server/db", () => ({
  db: mockDb,
}));

vi.mock("~/server/auth", () => ({
  getServerAuthSession: vi.fn(),
}));

vi.mock("~/server/platform-admin", () => ({
  isPlatformAdmin: mockIsPlatformAdmin,
}));

vi.mock("~/utils/common", () => ({
  isSelfHosted: mockIsSelfHosted,
  isCloud: () => !mockIsSelfHosted(),
  isEmailCleanupEnabled: () => false,
}));

vi.mock("~/server/service/domain-service", () => ({
  createDomain: vi.fn(),
  deleteDomain: vi.fn(),
  getDomain: vi.fn(),
  getDomains: vi.fn(),
  updateDomain: vi.fn(),
  listImportableDomainIdentities: mockListImportable,
  importDomainIdentities: mockImportIdentities,
}));

import { createCallerFactory } from "~/server/api/trpc";
import { domainRouter } from "~/server/api/routers/domain";

const createCaller = createCallerFactory(domainRouter);

function getContext() {
  return {
    db: mockDb,
    headers: new Headers(),
    session: {
      user: {
        id: 42,
        email: "owner@example.com",
        isWaitlisted: false,
        isAdmin: true,
        isBetaUser: true,
      },
    },
  } as any;
}

describe("domainRouter SES identity import", () => {
  beforeEach(() => {
    mockDb.teamUser.findFirst.mockReset();
    mockIsPlatformAdmin.mockReset();
    mockIsSelfHosted.mockReset();
    mockListImportable.mockReset();
    mockImportIdentities.mockReset();

    mockDb.teamUser.findFirst.mockResolvedValue({
      teamId: 10,
      userId: 42,
      role: "ADMIN",
      team: { id: 10, name: "Acme", sesTenantId: null },
    });
    mockIsPlatformAdmin.mockResolvedValue(true);
    mockIsSelfHosted.mockReturnValue(true);
    mockListImportable.mockResolvedValue([]);
    mockImportIdentities.mockResolvedValue({ imported: [], failed: [] });
  });

  it("lets the admin of a self-hosted instance list and import identities", async () => {
    const caller = createCaller(getContext());

    await caller.listImportableIdentities({ region: "eu-central-1" });
    await caller.importIdentities({
      region: "eu-central-1",
      names: ["example.com"],
    });

    expect(mockListImportable).toHaveBeenCalledWith("eu-central-1");
    expect(mockImportIdentities).toHaveBeenCalledWith(
      10,
      "eu-central-1",
      ["example.com"],
      undefined,
    );
  });

  it("rejects users who are not the platform admin", async () => {
    mockIsPlatformAdmin.mockResolvedValue(false);
    const caller = createCaller(getContext());

    await expect(
      caller.importIdentities({ region: "eu-central-1", names: ["a.com"] }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      caller.listImportableIdentities({ region: "eu-central-1" }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mockImportIdentities).not.toHaveBeenCalled();
    expect(mockListImportable).not.toHaveBeenCalled();
  });

  it("is not available on the cloud", async () => {
    mockIsSelfHosted.mockReturnValue(false);
    const caller = createCaller(getContext());

    await expect(
      caller.importIdentities({ region: "eu-central-1", names: ["a.com"] }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(mockImportIdentities).not.toHaveBeenCalled();
  });
});
