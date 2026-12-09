import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockDb, mockSuppressionService } = vi.hoisted(() => ({
  mockDb: {
    teamUser: {
      findFirst: vi.fn(),
    },
  },
  mockSuppressionService: {
    getSuppressionList: vi.fn(),
  },
}));

vi.mock("~/server/db", () => ({
  db: mockDb,
}));

vi.mock("~/server/auth", () => ({
  getServerAuthSession: vi.fn(),
}));

vi.mock("~/server/service/suppression-service", () => ({
  SuppressionService: mockSuppressionService,
}));

import { createCallerFactory } from "~/server/api/trpc";
import { suppressionRouter } from "~/server/api/routers/suppression";

const createCaller = createCallerFactory(suppressionRouter);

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

describe("suppressionRouter.getSuppressions pagination validation", () => {
  beforeEach(() => {
    mockDb.teamUser.findFirst.mockReset();
    mockSuppressionService.getSuppressionList.mockReset();

    mockDb.teamUser.findFirst.mockResolvedValue({
      teamId: 10,
      userId: 42,
      role: "ADMIN",
      team: { id: 10, name: "Acme" },
    });

    mockSuppressionService.getSuppressionList.mockResolvedValue({
      suppressions: [],
      total: 0,
    });
  });

  it("rejects fractional page values before calling SuppressionService", async () => {
    const caller = createCaller(getContext());

    await expect(
      caller.getSuppressions({
        page: 1.5,
        limit: 20,
        search: "alice@example.com",
      }),
    ).rejects.toThrow(/Expected integer|int/i);

    expect(mockSuppressionService.getSuppressionList).not.toHaveBeenCalled();
  });

  it("rejects fractional limit values before calling SuppressionService", async () => {
    const caller = createCaller(getContext());

    await expect(
      caller.getSuppressions({
        page: 1,
        limit: 1.5,
        search: "alice@example.com",
      }),
    ).rejects.toThrow(/Expected integer|int/i);

    expect(mockSuppressionService.getSuppressionList).not.toHaveBeenCalled();
  });

  it("accepts valid integer page and limit values", async () => {
    const caller = createCaller(getContext());

    const result = await caller.getSuppressions({
      page: 2,
      limit: 50,
    });

    expect(mockSuppressionService.getSuppressionList).toHaveBeenCalledWith({
      teamId: 10,
      page: 2,
      limit: 50,
      search: undefined,
      reason: undefined,
      sortBy: "createdAt",
      sortOrder: "desc",
    });
    expect(result.pagination).toEqual({
      page: 2,
      limit: 50,
      totalCount: 0,
      totalPages: 0,
      hasNext: false,
      hasPrev: true,
    });
  });

  it("applies default page and limit values when omitted", async () => {
    const caller = createCaller(getContext());

    const result = await caller.getSuppressions({});

    expect(mockSuppressionService.getSuppressionList).toHaveBeenCalledWith({
      teamId: 10,
      page: 1,
      limit: 20,
      search: undefined,
      reason: undefined,
      sortBy: "createdAt",
      sortOrder: "desc",
    });
    expect(result.pagination).toEqual({
      page: 1,
      limit: 20,
      totalCount: 0,
      totalPages: 0,
      hasNext: false,
      hasPrev: false,
    });
  });
});
