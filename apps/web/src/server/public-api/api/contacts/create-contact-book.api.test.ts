import { beforeEach, describe, expect, it, vi } from "vitest";
import { UnsendApiError } from "~/server/public-api/api-error";

const {
  mockGetTeamFromToken,
  mockRedis,
  mockDb,
  mockCreateContactBook,
  mockUpdateContactBook,
  mockTransactionClient,
  mockValidateApiKeyDomainAccess,
  mockGetDoubleOptInFallbackFrom,
} = vi.hoisted(() => ({
  mockGetTeamFromToken: vi.fn(),
  mockRedis: {
    incr: vi.fn(),
    expire: vi.fn(),
    ttl: vi.fn(),
  },
  mockDb: {
    $transaction: vi.fn(),
  },
  mockCreateContactBook: vi.fn(),
  mockUpdateContactBook: vi.fn(),
  mockTransactionClient: {
    contactBook: {},
  },
  mockValidateApiKeyDomainAccess: vi.fn(),
  mockGetDoubleOptInFallbackFrom: vi.fn(),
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

vi.mock("~/server/service/contact-book-service", () => ({
  createContactBookUnlocked: mockCreateContactBook,
  updateContactBook: mockUpdateContactBook,
}));

vi.mock("~/server/service/domain-service", () => ({
  validateApiKeyDomainAccess: mockValidateApiKeyDomainAccess,
}));

vi.mock("~/server/service/double-opt-in-service", () => ({
  getDoubleOptInFallbackFrom: mockGetDoubleOptInFallbackFrom,
}));

vi.mock("~/server/service/plan-limit-lock", () => ({
  withPlanLimitLock: (_teamId: number, _resource: string, fn: () => unknown) =>
    fn(),
}));

vi.mock("~/utils/common", () => ({
  isSelfHosted: () => false,
}));

import { getApp } from "~/server/public-api/hono";
import createContactBookRoute from "~/server/public-api/api/contacts/create-contact-book";

function buildContactBook(overrides?: Record<string, unknown>) {
  return {
    id: "cb_1",
    name: "Newsletter",
    teamId: 1,
    properties: {},
    variables: [],
    emoji: "📙",
    doubleOptInEnabled: true,
    doubleOptInFrom: null,
    doubleOptInSubject: "Please confirm your subscription",
    doubleOptInContent: '{"type":"doc"}',
    createdAt: new Date("2026-03-01T00:00:00.000Z"),
    updatedAt: new Date("2026-03-01T00:00:00.000Z"),
    ...overrides,
  };
}

describe("POST /v1/contactBooks", () => {
  beforeEach(() => {
    mockGetTeamFromToken.mockReset();
    mockRedis.incr.mockReset();
    mockRedis.expire.mockReset();
    mockRedis.ttl.mockReset();
    mockDb.$transaction.mockReset();
    mockCreateContactBook.mockReset();
    mockUpdateContactBook.mockReset();
    mockValidateApiKeyDomainAccess.mockReset();
    mockGetDoubleOptInFallbackFrom.mockReset();

    mockGetTeamFromToken.mockResolvedValue({
      id: 1,
      apiRateLimit: 20,
      apiKeyId: 11,
      apiKey: { domainId: null },
    });

    mockRedis.incr.mockResolvedValue(1);
    mockRedis.expire.mockResolvedValue(1);
    mockRedis.ttl.mockResolvedValue(1);

    mockDb.$transaction.mockImplementation(async (callback: any) =>
      callback(mockTransactionClient),
    );
  });

  it("creates a contact book with only the required name", async () => {
    const created = buildContactBook();
    mockCreateContactBook.mockResolvedValue(created);

    const app = getApp();
    createContactBookRoute(app);

    const response = await app.request("http://localhost/api/v1/contactBooks", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Newsletter",
      }),
    });

    expect(response.status).toBe(200);
    expect(mockDb.$transaction).toHaveBeenCalledTimes(1);
    expect(mockCreateContactBook).toHaveBeenCalledWith(
      1,
      "Newsletter",
      undefined,
      mockTransactionClient,
    );
    expect(mockUpdateContactBook).not.toHaveBeenCalled();

    const body = await response.json();
    expect(body).toMatchObject({
      id: "cb_1",
      name: "Newsletter",
      properties: {},
      teamId: 1,
    });
  });

  it("applies optional fields via update inside the same transaction", async () => {
    const created = buildContactBook({ id: "cb_2", name: "Product Updates" });
    const updated = buildContactBook({
      id: "cb_2",
      name: "Product Updates",
      emoji: "📬",
      properties: { tier: "gold" },
      doubleOptInEnabled: false,
      doubleOptInFrom: "Marketing <hello@example.com>",
      doubleOptInSubject: "Confirm your subscription",
      doubleOptInContent: '{"type":"doc","content":[]}',
    });

    mockCreateContactBook.mockResolvedValue(created);
    mockUpdateContactBook.mockResolvedValue(updated);

    const app = getApp();
    createContactBookRoute(app);

    const response = await app.request("http://localhost/api/v1/contactBooks", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Product Updates",
        emoji: "📬",
        properties: { tier: "gold" },
        doubleOptInEnabled: false,
        doubleOptInFrom: "Marketing <hello@example.com>",
        doubleOptInSubject: "Confirm your subscription",
        doubleOptInContent: '{"type":"doc","content":[]}',
      }),
    });

    expect(response.status).toBe(200);
    expect(mockCreateContactBook).toHaveBeenCalledWith(
      1,
      "Product Updates",
      undefined,
      mockTransactionClient,
    );
    expect(mockUpdateContactBook).toHaveBeenCalledWith(
      "cb_2",
      {
        emoji: "📬",
        properties: { tier: "gold" },
        doubleOptInEnabled: false,
        doubleOptInFrom: "Marketing <hello@example.com>",
        doubleOptInSubject: "Confirm your subscription",
        doubleOptInContent: '{"type":"doc","content":[]}',
      },
      mockTransactionClient,
    );

    const body = await response.json();
    expect(body).toMatchObject({
      id: "cb_2",
      doubleOptInEnabled: false,
      doubleOptInFrom: "Marketing <hello@example.com>",
      properties: { tier: "gold" },
    });
  });

  it("treats null doubleOptInFrom as an explicit optional update", async () => {
    const created = buildContactBook({ id: "cb_3" });
    const updated = buildContactBook({ id: "cb_3", doubleOptInFrom: null });
    mockCreateContactBook.mockResolvedValue(created);
    mockUpdateContactBook.mockResolvedValue(updated);

    const app = getApp();
    createContactBookRoute(app);

    const response = await app.request("http://localhost/api/v1/contactBooks", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Announcements",
        doubleOptInFrom: null,
      }),
    });

    expect(response.status).toBe(200);
    expect(mockUpdateContactBook).toHaveBeenCalledWith(
      "cb_3",
      expect.objectContaining({
        doubleOptInFrom: null,
      }),
      mockTransactionClient,
    );
  });

  it("passes variables through createContactBook and returns them", async () => {
    const created = buildContactBook({
      id: "cb_4",
      name: "Customers",
      variables: ["company", "plan"],
    });
    mockCreateContactBook.mockResolvedValue(created);

    const app = getApp();
    createContactBookRoute(app);

    const response = await app.request("http://localhost/api/v1/contactBooks", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Customers",
        variables: ["company", "plan"],
      }),
    });

    expect(response.status).toBe(200);
    expect(mockCreateContactBook).toHaveBeenCalledWith(
      1,
      "Customers",
      ["company", "plan"],
      mockTransactionClient,
    );

    const body = await response.json();
    expect(body).toMatchObject({
      id: "cb_4",
      name: "Customers",
      variables: ["company", "plan"],
    });
  });

  it("returns BAD_REQUEST when name is missing", async () => {
    const app = getApp();
    createContactBookRoute(app);

    const response = await app.request("http://localhost/api/v1/contactBooks", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        emoji: "📬",
      }),
    });

    expect(response.status).toBe(400);
    expect(mockCreateContactBook).not.toHaveBeenCalled();

    const body = await response.json();
    expect(body).toMatchObject({
      error: {
        name: "ZodError",
        issues: [
          expect.objectContaining({
            path: ["name"],
          }),
        ],
      },
    });
  });

  it("returns BAD_REQUEST when name is empty", async () => {
    const app = getApp();
    createContactBookRoute(app);

    const response = await app.request("http://localhost/api/v1/contactBooks", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "",
      }),
    });

    expect(response.status).toBe(400);
    expect(mockCreateContactBook).not.toHaveBeenCalled();

    const body = await response.json();
    expect(body).toMatchObject({
      error: {
        name: "ZodError",
        issues: [
          expect.objectContaining({
            path: ["name"],
          }),
        ],
      },
    });
  });

  it("returns service-level errors from optional field updates", async () => {
    mockCreateContactBook.mockResolvedValue(buildContactBook({ id: "cb_4" }));
    mockUpdateContactBook.mockRejectedValue(
      new UnsendApiError({
        code: "BAD_REQUEST",
        message: "doubleOptInFrom must use a verified domain",
      }),
    );

    const app = getApp();
    createContactBookRoute(app);

    const response = await app.request("http://localhost/api/v1/contactBooks", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Announcements",
        doubleOptInFrom: "News <hello@unverified.example>",
      }),
    });

    expect(response.status).toBe(400);
    expect(mockCreateContactBook).toHaveBeenCalledTimes(1);
    expect(mockUpdateContactBook).toHaveBeenCalledTimes(1);

    const body = await response.json();
    expect(body).toMatchObject({
      error: {
        code: "BAD_REQUEST",
        message: "doubleOptInFrom must use a verified domain",
      },
    });
  });
  it("does not check sender domain access for unrestricted API keys", async () => {
    mockCreateContactBook.mockResolvedValue(buildContactBook({ id: "cb_5" }));
    mockUpdateContactBook.mockResolvedValue(
      buildContactBook({ id: "cb_5", doubleOptInFrom: "hello@other.example" }),
    );

    const app = getApp();
    createContactBookRoute(app);

    const response = await app.request("http://localhost/api/v1/contactBooks", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Announcements",
        doubleOptInFrom: "hello@other.example",
      }),
    });

    expect(response.status).toBe(200);
    expect(mockValidateApiKeyDomainAccess).not.toHaveBeenCalled();
  });

  it("allows a domain-restricted API key to use a sender on its domain", async () => {
    mockGetTeamFromToken.mockResolvedValue({
      id: 1,
      apiRateLimit: 20,
      apiKeyId: 11,
      apiKey: { domainId: 5 },
    });
    mockValidateApiKeyDomainAccess.mockResolvedValue({
      id: 5,
      name: "example.com",
    });
    mockCreateContactBook.mockResolvedValue(buildContactBook({ id: "cb_6" }));
    mockUpdateContactBook.mockResolvedValue(
      buildContactBook({ id: "cb_6", doubleOptInFrom: "hello@example.com" }),
    );

    const app = getApp();
    createContactBookRoute(app);

    const response = await app.request("http://localhost/api/v1/contactBooks", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Announcements",
        doubleOptInFrom: " hello@example.com ",
      }),
    });

    expect(response.status).toBe(200);
    expect(mockValidateApiKeyDomainAccess).toHaveBeenCalledWith(
      "hello@example.com",
      1,
      { domainId: 5 },
      mockDb,
    );
    expect(mockCreateContactBook).toHaveBeenCalledTimes(1);
  });

  it("rejects a domain-restricted API key using a sender on another domain", async () => {
    mockGetTeamFromToken.mockResolvedValue({
      id: 1,
      apiRateLimit: 20,
      apiKeyId: 11,
      apiKey: { domainId: 5 },
    });
    mockValidateApiKeyDomainAccess.mockRejectedValue(
      new UnsendApiError({
        code: "FORBIDDEN",
        message: "API key does not have access to domain: other.example",
      }),
    );

    const app = getApp();
    createContactBookRoute(app);

    const response = await app.request("http://localhost/api/v1/contactBooks", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Announcements",
        doubleOptInEnabled: true,
        doubleOptInFrom: "hello@other.example",
      }),
    });

    expect(response.status).toBe(403);
    expect(mockDb.$transaction).not.toHaveBeenCalled();
    expect(mockCreateContactBook).not.toHaveBeenCalled();
    expect(mockUpdateContactBook).not.toHaveBeenCalled();

    const body = await response.json();
    expect(body).toMatchObject({
      error: {
        code: "FORBIDDEN",
        message: "API key does not have access to domain: other.example",
      },
    });
  });

  it("skips the sender check for a domain-restricted key creating a disabled book without a sender", async () => {
    mockGetTeamFromToken.mockResolvedValue({
      id: 1,
      apiRateLimit: 20,
      apiKeyId: 11,
      apiKey: { domainId: 5 },
    });
    mockCreateContactBook.mockResolvedValue(buildContactBook({ id: "cb_7" }));
    mockUpdateContactBook.mockResolvedValue(buildContactBook({ id: "cb_7" }));

    const app = getApp();
    createContactBookRoute(app);

    const response = await app.request("http://localhost/api/v1/contactBooks", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: "Announcements",
        doubleOptInEnabled: false,
        doubleOptInFrom: null,
      }),
    });

    expect(response.status).toBe(200);
    expect(mockGetDoubleOptInFallbackFrom).not.toHaveBeenCalled();
    expect(mockValidateApiKeyDomainAccess).not.toHaveBeenCalled();
  });

  describe("domain-restricted key and the fallback double opt-in sender", () => {
    beforeEach(() => {
      mockGetTeamFromToken.mockResolvedValue({
        id: 1,
        apiRateLimit: 20,
        apiKeyId: 11,
        apiKey: { domainId: 5 },
      });
    });

    async function createBook(body: Record<string, unknown>) {
      const app = getApp();
      createContactBookRoute(app);

      return app.request("http://localhost/api/v1/contactBooks", {
        method: "POST",
        headers: {
          Authorization: "Bearer test-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ name: "Announcements", ...body }),
      });
    }

    it("rejects when the fallback sender is on another domain", async () => {
      mockGetDoubleOptInFallbackFrom.mockResolvedValue("hello@other.example");
      mockValidateApiKeyDomainAccess.mockRejectedValue(
        new UnsendApiError({
          code: "FORBIDDEN",
          message: "API key does not have access to domain: other.example",
        }),
      );

      const response = await createBook({
        doubleOptInEnabled: true,
        doubleOptInSubject: "Confirm",
      });

      expect(response.status).toBe(403);
      expect(mockGetDoubleOptInFallbackFrom).toHaveBeenCalledWith(1, mockDb);
      expect(mockValidateApiKeyDomainAccess).toHaveBeenCalledWith(
        "hello@other.example",
        1,
        { domainId: 5 },
        mockDb,
      );
      expect(mockDb.$transaction).not.toHaveBeenCalled();
      expect(mockCreateContactBook).not.toHaveBeenCalled();
    });

    it("checks the fallback sender when the sender is explicitly cleared", async () => {
      mockGetDoubleOptInFallbackFrom.mockResolvedValue("hello@other.example");
      mockValidateApiKeyDomainAccess.mockRejectedValue(
        new UnsendApiError({
          code: "FORBIDDEN",
          message: "API key does not have access to domain: other.example",
        }),
      );

      const response = await createBook({
        doubleOptInEnabled: true,
        doubleOptInFrom: "  ",
      });

      expect(response.status).toBe(403);
      expect(mockCreateContactBook).not.toHaveBeenCalled();
    });

    it("allows it when the fallback sender is on the key's domain", async () => {
      mockGetDoubleOptInFallbackFrom.mockResolvedValue("hello@example.com");
      mockValidateApiKeyDomainAccess.mockResolvedValue({
        id: 5,
        name: "example.com",
      });
      mockCreateContactBook.mockResolvedValue(buildContactBook({ id: "cb_8" }));
      mockUpdateContactBook.mockResolvedValue(buildContactBook({ id: "cb_8" }));

      const response = await createBook({ doubleOptInEnabled: true });

      expect(response.status).toBe(200);
      expect(mockValidateApiKeyDomainAccess).toHaveBeenCalledWith(
        "hello@example.com",
        1,
        { domainId: 5 },
        mockDb,
      );
      expect(mockCreateContactBook).toHaveBeenCalledTimes(1);
    });

    it("skips the check when the team has no verified domain", async () => {
      mockGetDoubleOptInFallbackFrom.mockResolvedValue(null);
      mockCreateContactBook.mockResolvedValue(buildContactBook({ id: "cb_9" }));
      mockUpdateContactBook.mockResolvedValue(buildContactBook({ id: "cb_9" }));

      const response = await createBook({ doubleOptInEnabled: true });

      expect(response.status).toBe(200);
      expect(mockValidateApiKeyDomainAccess).not.toHaveBeenCalled();
    });

    it("does not look up a fallback when double opt-in is disabled", async () => {
      mockCreateContactBook.mockResolvedValue(
        buildContactBook({ id: "cb_10" }),
      );
      mockUpdateContactBook.mockResolvedValue(
        buildContactBook({ id: "cb_10", doubleOptInEnabled: false }),
      );

      const response = await createBook({
        doubleOptInEnabled: false,
        doubleOptInSubject: "Confirm",
      });

      expect(response.status).toBe(200);
      expect(mockGetDoubleOptInFallbackFrom).not.toHaveBeenCalled();
      expect(mockValidateApiKeyDomainAccess).not.toHaveBeenCalled();
    });

    // New books start with double opt-in enabled and no sender, so the
    // fallback sender is checked even when no double opt-in fields are sent.
    describe.each([
      ["no double opt-in fields", {}],
      ["only a subject", { doubleOptInSubject: "Confirm" }],
    ])("created with %s", (_label, body) => {
      it("rejects when the fallback sender is on another domain", async () => {
        mockGetDoubleOptInFallbackFrom.mockResolvedValue("hello@other.example");
        mockValidateApiKeyDomainAccess.mockRejectedValue(
          new UnsendApiError({
            code: "FORBIDDEN",
            message: "API key does not have access to domain: other.example",
          }),
        );

        const response = await createBook(body);

        expect(response.status).toBe(403);
        expect(mockGetDoubleOptInFallbackFrom).toHaveBeenCalledWith(1, mockDb);
        expect(mockValidateApiKeyDomainAccess).toHaveBeenCalledWith(
          "hello@other.example",
          1,
          { domainId: 5 },
          mockDb,
        );
        expect(mockDb.$transaction).not.toHaveBeenCalled();
        expect(mockCreateContactBook).not.toHaveBeenCalled();
      });

      it("allows it when the fallback sender is on the key's domain", async () => {
        mockGetDoubleOptInFallbackFrom.mockResolvedValue("hello@example.com");
        mockValidateApiKeyDomainAccess.mockResolvedValue({
          id: 5,
          name: "example.com",
        });
        mockCreateContactBook.mockResolvedValue(
          buildContactBook({ id: "cb_11" }),
        );
        mockUpdateContactBook.mockResolvedValue(
          buildContactBook({ id: "cb_11" }),
        );

        const response = await createBook(body);

        expect(response.status).toBe(200);
        expect(mockValidateApiKeyDomainAccess).toHaveBeenCalledWith(
          "hello@example.com",
          1,
          { domainId: 5 },
          mockDb,
        );
        expect(mockCreateContactBook).toHaveBeenCalledTimes(1);
      });
    });
  });
});
