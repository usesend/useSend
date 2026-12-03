import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainStatus } from "@prisma/client";

const { mockDb, mockService, mockEnv } = vi.hoisted(() => ({
  mockDb: {
    teamUser: { findFirst: vi.fn() },
    domain: { findUnique: vi.fn() },
  },
  mockService: {
    isDodomainConfigured: vi.fn(),
    createDodomainSession: vi.fn(),
  },
  mockEnv: { NEXTAUTH_URL: "https://app.example.com/" },
}));

vi.mock("~/server/db", () => ({ db: mockDb }));
vi.mock("~/server/auth", () => ({ getServerAuthSession: vi.fn() }));
vi.mock("~/env", () => ({ env: mockEnv }));
vi.mock("~/server/service/domain-service", () => ({
  createDomain: vi.fn(),
  deleteDomain: vi.fn(),
  getDomain: vi.fn(),
  getDomains: vi.fn(),
  updateDomain: vi.fn(),
}));
vi.mock("~/server/service/email-service", () => ({ sendEmail: vi.fn() }));
vi.mock("~/server/service/ses-settings-service", () => ({
  SesSettingsService: {},
}));
vi.mock("~/server/service/dodomain-service", () => ({
  isDodomainConfigured: mockService.isDodomainConfigured,
  createDodomainSession: mockService.createDodomainSession,
  DodomainError: class DodomainError extends Error {},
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
        isAdmin: false,
        isBetaUser: true,
      },
    },
  } as any;
}

describe("domainRouter doDomain", () => {
  beforeEach(() => {
    mockService.isDodomainConfigured.mockReset();
    mockService.createDodomainSession.mockReset();
    mockEnv.NEXTAUTH_URL = "https://app.example.com/";
    mockDb.domain.findUnique.mockReset();
    mockDb.teamUser.findFirst.mockReset();

    mockService.isDodomainConfigured.mockReturnValue(true);
    mockService.createDodomainSession.mockResolvedValue({
      connectUrl: "https://app.dodomain.io/connect/abc",
    });
    mockDb.teamUser.findFirst.mockResolvedValue({
      teamId: 10,
      userId: 42,
      role: "ADMIN",
      team: { id: 10, name: "Acme" },
    });
    mockDb.domain.findUnique.mockResolvedValue({
      id: 5,
      teamId: 10,
      name: "example.com",
      status: DomainStatus.PENDING,
    });
  });

  it("reports whether doDomain is configured", async () => {
    const caller = createCaller(getContext());

    expect(await caller.dodomainEnabled()).toBe(true);

    mockService.isDodomainConfigured.mockReturnValue(false);
    expect(await caller.dodomainEnabled()).toBe(false);
  });

  it("creates a session that returns to the domain page", async () => {
    const caller = createCaller(getContext());

    const result = await caller.createDodomainSession({ id: 5 });

    expect(result).toEqual({
      connectUrl: "https://app.dodomain.io/connect/abc",
    });
    expect(mockDb.domain.findUnique).toHaveBeenCalledWith({
      where: { id: 5, teamId: 10 },
    });
    expect(mockService.createDodomainSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: 5 }),
      "https://app.example.com/domains/5?dodomain=returned",
    );
  });

  it("adds https when the app URL is a bare host", async () => {
    mockEnv.NEXTAUTH_URL = "usesend-preview.vercel.app";
    const caller = createCaller(getContext());

    await caller.createDodomainSession({ id: 5 });

    expect(mockService.createDodomainSession).toHaveBeenCalledWith(
      expect.objectContaining({ id: 5 }),
      "https://usesend-preview.vercel.app/domains/5?dodomain=returned",
    );
  });

  it("refuses a domain that is not in the caller's team", async () => {
    mockDb.domain.findUnique.mockResolvedValue(null);
    const caller = createCaller(getContext());

    await expect(
      caller.createDodomainSession({ id: 99 }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(mockService.createDodomainSession).not.toHaveBeenCalled();
  });

  it("refuses when doDomain is not configured", async () => {
    mockService.isDodomainConfigured.mockReturnValue(false);
    const caller = createCaller(getContext());

    await expect(caller.createDodomainSession({ id: 5 })).rejects.toMatchObject(
      { code: "BAD_REQUEST" },
    );
    expect(mockService.createDodomainSession).not.toHaveBeenCalled();
  });

  it("refuses a domain that is already verified", async () => {
    mockDb.domain.findUnique.mockResolvedValue({
      id: 5,
      teamId: 10,
      name: "example.com",
      status: DomainStatus.SUCCESS,
    });
    const caller = createCaller(getContext());

    await expect(caller.createDodomainSession({ id: 5 })).rejects.toMatchObject(
      { code: "BAD_REQUEST" },
    );
    expect(mockService.createDodomainSession).not.toHaveBeenCalled();
  });
});
