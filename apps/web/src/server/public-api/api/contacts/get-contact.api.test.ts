import { beforeEach, describe, expect, it, vi } from "vitest";
import { getApp } from "~/server/public-api/hono";
import getContact from "~/server/public-api/api/contacts/get-contact";
import getContacts from "~/server/public-api/api/contacts/get-contacts";

const { mockGetTeamFromToken, mockRedis, mockDb } = vi.hoisted(() => ({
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
    contact: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
    },
  },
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

describe("GET contact and contact list", () => {
  beforeEach(() => {
    mockGetTeamFromToken.mockReset();
    mockRedis.incr.mockReset();
    mockRedis.expire.mockReset();
    mockRedis.ttl.mockReset();
    mockDb.contactBook.findUnique.mockReset();
    mockDb.contact.findFirst.mockReset();
    mockDb.contact.findMany.mockReset();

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
  });

  it("does not return a contact outside the requested contact book", async () => {
    mockDb.contact.findFirst.mockResolvedValue(null);

    const app = getApp();
    getContact(app);

    const response = await app.request(
      "http://localhost/api/v1/contactBooks/cb_team_1/contacts/contact_other_team",
      {
        headers: {
          Authorization: "Bearer test-key",
        },
      },
    );

    expect(response.status).toBe(404);

    const body = await response.json();
    expect(body).toMatchObject({
      error: {
        code: "NOT_FOUND",
      },
    });

    expect(mockDb.contact.findFirst).toHaveBeenCalledWith({
      where: {
        id: "contact_other_team",
        contactBookId: "cb_team_1",
      },
    });
  });

  it.each([
    {
      name: "confirmed via double opt-in",
      doubleOptInConfirmedAt: new Date("2026-02-08T10:15:00.000Z"),
      expected: "2026-02-08T10:15:00.000Z",
    },
    {
      name: "never confirmed",
      doubleOptInConfirmedAt: null,
      expected: null,
    },
  ])(
    "returns doubleOptInConfirmedAt for a contact that was $name",
    async ({ doubleOptInConfirmedAt, expected }) => {
      const contact = {
        id: "contact_1",
        email: "alice@example.com",
        firstName: null,
        lastName: null,
        subscribed: true,
        unsubscribeReason: null,
        properties: {},
        contactBookId: "cb_team_1",
        createdAt: new Date("2026-02-01T00:00:00.000Z"),
        updatedAt: new Date("2026-02-09T00:00:00.000Z"),
        doubleOptInConfirmedAt,
      };
      mockDb.contact.findFirst.mockResolvedValue(contact);
      mockDb.contact.findMany.mockResolvedValue([contact]);

      const app = getApp();
      getContact(app);
      getContacts(app);

      const response = await app.request(
        "http://localhost/api/v1/contactBooks/cb_team_1/contacts/contact_1",
        {
          headers: {
            Authorization: "Bearer test-key",
          },
        },
      );

      expect(response.status).toBe(200);

      const body = await response.json();
      expect(body).toHaveProperty("doubleOptInConfirmedAt", expected);

      const list = await app.request(
        "http://localhost/api/v1/contactBooks/cb_team_1/contacts",
        { headers: { Authorization: "Bearer test-key" } },
      );
      expect(list.status).toBe(200);
      expect(await list.json()).toMatchObject([
        { doubleOptInConfirmedAt: expected },
      ]);
    },
  );
});
