import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockGetTeamFromToken, mockRedis, mockDb, mockUpdateContact } =
  vi.hoisted(() => ({
    mockGetTeamFromToken: vi.fn(),
    mockRedis: {
      incr: vi.fn(),
      expire: vi.fn(),
      ttl: vi.fn(),
    },
    mockDb: {
      contactBook: {
        findUnique: vi.fn(),
      },
    },
    mockUpdateContact: vi.fn(),
  }));

vi.mock("~/server/public-api/auth", () => ({
  getTeamFromToken: mockGetTeamFromToken,
}));

vi.mock("~/server/redis", () => ({
  getRedis: () => mockRedis,
  redisKey: (key: string) => key,
}));

vi.mock("~/server/db", () => ({
  db: mockDb,
}));

vi.mock("~/utils/common", () => ({
  isSelfHosted: () => false,
}));

vi.mock("~/server/service/contact-service", () => ({
  updateContactInContactBook: mockUpdateContact,
}));

import { getApp } from "~/server/public-api/hono";
import updateContactInfo from "~/server/public-api/api/contacts/update-contact";

describe("PATCH /v1/contactBooks/{contactBookId}/contacts/{contactId}", () => {
  beforeEach(() => {
    mockGetTeamFromToken.mockReset();
    mockRedis.incr.mockReset();
    mockRedis.expire.mockReset();
    mockRedis.ttl.mockReset();
    mockDb.contactBook.findUnique.mockReset();
    mockUpdateContact.mockReset();

    mockGetTeamFromToken.mockResolvedValue({
      id: 1,
      apiRateLimit: 20,
      apiKeyId: 11,
      apiKey: { domainId: null },
    });

    mockRedis.incr.mockResolvedValue(1);
    mockRedis.expire.mockResolvedValue(1);
    mockRedis.ttl.mockResolvedValue(1);

    mockDb.contactBook.findUnique.mockResolvedValue({
      id: "cb_team_1",
      teamId: 1,
    });
    mockUpdateContact.mockResolvedValue({ id: "contact_1" });
  });

  it("does not let API clients set doubleOptInConfirmedAt", async () => {
    const app = getApp();
    updateContactInfo(app);

    const response = await app.request(
      "http://localhost/api/v1/contactBooks/cb_team_1/contacts/contact_1",
      {
        method: "PATCH",
        headers: {
          Authorization: "Bearer test-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          subscribed: true,
          doubleOptInConfirmedAt: "2026-02-08T10:15:00.000Z",
        }),
      },
    );

    expect(response.status).toBe(200);
    expect(mockUpdateContact).toHaveBeenCalledWith(
      "contact_1",
      "cb_team_1",
      { subscribed: true },
      1,
    );
  });
});
