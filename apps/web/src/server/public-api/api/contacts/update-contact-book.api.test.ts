import { beforeEach, describe, expect, it, vi } from "vitest";
import { UnsendApiError } from "~/server/public-api/api-error";

const {
  mockGetTeamFromToken,
  mockRedis,
  mockDb,
  mockUpdateContactBook,
  mockValidateApiKeyDomainAccess,
  mockGetDoubleOptInFallbackFrom,
  mockTx,
} = vi.hoisted(() => {
  const mockTx = {
    $queryRaw: vi.fn(),
    contactBook: {
      findUnique: vi.fn(),
    },
  };

  return {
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
      $transaction: vi.fn(),
    },
    mockUpdateContactBook: vi.fn(),
    mockValidateApiKeyDomainAccess: vi.fn(),
    mockGetDoubleOptInFallbackFrom: vi.fn(),
    mockTx,
  };
});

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
  updateContactBook: mockUpdateContactBook,
}));

vi.mock("~/server/service/domain-service", () => ({
  validateApiKeyDomainAccess: mockValidateApiKeyDomainAccess,
}));

vi.mock("~/server/service/double-opt-in-service", () => ({
  getDoubleOptInFallbackFrom: mockGetDoubleOptInFallbackFrom,
}));

vi.mock("~/utils/common", () => ({
  isSelfHosted: () => false,
}));

import { getApp } from "~/server/public-api/hono";
import updateContactBookRoute from "~/server/public-api/api/contacts/update-contact-book";

function buildContactBook(overrides?: Record<string, unknown>) {
  return {
    id: "cb_1",
    name: "Newsletter",
    teamId: 1,
    properties: {},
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

describe("PATCH /v1/contactBooks/{contactBookId}", () => {
  beforeEach(() => {
    mockGetTeamFromToken.mockReset();
    mockRedis.incr.mockReset();
    mockRedis.expire.mockReset();
    mockRedis.ttl.mockReset();
    mockDb.contactBook.findUnique.mockReset();
    mockUpdateContactBook.mockReset();
    mockValidateApiKeyDomainAccess.mockReset();
    mockGetDoubleOptInFallbackFrom.mockReset();
    mockDb.$transaction.mockReset();
    mockTx.$queryRaw.mockReset();
    mockTx.contactBook.findUnique.mockReset();

    mockDb.$transaction.mockImplementation(async (callback: any) =>
      callback(mockTx),
    );
    mockTx.$queryRaw.mockResolvedValue([{ id: "cb_1" }]);
    mockTx.contactBook.findUnique.mockResolvedValue({
      doubleOptInEnabled: false,
      doubleOptInFrom: null,
    });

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
      id: "cb_1",
      teamId: 1,
    });
  });

  it("updates contact book name", async () => {
    mockUpdateContactBook.mockResolvedValue(
      buildContactBook({
        name: "Leads",
      }),
    );

    const app = getApp();
    updateContactBookRoute(app);

    const response = await app.request(
      "http://localhost/api/v1/contactBooks/cb_1",
      {
        method: "PATCH",
        headers: {
          Authorization: "Bearer test-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Leads",
        }),
      },
    );

    expect(response.status).toBe(200);
    expect(mockDb.contactBook.findUnique).toHaveBeenCalledWith({
      where: { id: "cb_1", teamId: 1 },
    });
    expect(mockUpdateContactBook).toHaveBeenCalledWith(
      "cb_1",
      {
        name: "Leads",
      },
      mockTx,
    );

    const body = await response.json();
    expect(body).toMatchObject({
      id: "cb_1",
      name: "Leads",
      properties: {},
    });
  });

  it("updates double opt-in optional fields", async () => {
    mockUpdateContactBook.mockResolvedValue(
      buildContactBook({
        doubleOptInEnabled: false,
        doubleOptInFrom: "Marketing <hello@example.com>",
        doubleOptInSubject: "Confirm your subscription",
        doubleOptInContent: '{"type":"doc","content":[]}',
      }),
    );

    const app = getApp();
    updateContactBookRoute(app);

    const response = await app.request(
      "http://localhost/api/v1/contactBooks/cb_1",
      {
        method: "PATCH",
        headers: {
          Authorization: "Bearer test-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          doubleOptInEnabled: false,
          doubleOptInFrom: "Marketing <hello@example.com>",
          doubleOptInSubject: "Confirm your subscription",
          doubleOptInContent: '{"type":"doc","content":[]}',
        }),
      },
    );

    expect(response.status).toBe(200);
    expect(mockUpdateContactBook).toHaveBeenCalledWith(
      "cb_1",
      {
        doubleOptInEnabled: false,
        doubleOptInFrom: "Marketing <hello@example.com>",
        doubleOptInSubject: "Confirm your subscription",
        doubleOptInContent: '{"type":"doc","content":[]}',
      },
      mockTx,
    );
  });

  it("allows empty JSON body and forwards no-op update", async () => {
    mockUpdateContactBook.mockResolvedValue(buildContactBook());

    const app = getApp();
    updateContactBookRoute(app);

    const response = await app.request(
      "http://localhost/api/v1/contactBooks/cb_1",
      {
        method: "PATCH",
        headers: {
          Authorization: "Bearer test-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({}),
      },
    );

    expect(response.status).toBe(200);
    expect(mockUpdateContactBook).toHaveBeenCalledWith("cb_1", {}, mockTx);
  });

  it("returns NOT_FOUND when contact book is outside team scope", async () => {
    mockDb.contactBook.findUnique.mockResolvedValue(null);

    const app = getApp();
    updateContactBookRoute(app);

    const response = await app.request(
      "http://localhost/api/v1/contactBooks/cb_not_mine",
      {
        method: "PATCH",
        headers: {
          Authorization: "Bearer test-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "Should fail",
        }),
      },
    );

    expect(response.status).toBe(404);
    expect(mockUpdateContactBook).not.toHaveBeenCalled();

    const body = await response.json();
    expect(body).toMatchObject({
      error: {
        code: "NOT_FOUND",
        message: "Contact book not found for this team",
      },
    });
  });

  it("returns BAD_REQUEST when name is empty", async () => {
    const app = getApp();
    updateContactBookRoute(app);

    const response = await app.request(
      "http://localhost/api/v1/contactBooks/cb_1",
      {
        method: "PATCH",
        headers: {
          Authorization: "Bearer test-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: "",
        }),
      },
    );

    expect(response.status).toBe(400);
    expect(mockUpdateContactBook).not.toHaveBeenCalled();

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

  it("returns service errors from update", async () => {
    mockUpdateContactBook.mockRejectedValue(
      new UnsendApiError({
        code: "BAD_REQUEST",
        message:
          "Double opt-in email content must include the {{doubleOptInUrl}} placeholder",
      }),
    );

    const app = getApp();
    updateContactBookRoute(app);

    const response = await app.request(
      "http://localhost/api/v1/contactBooks/cb_1",
      {
        method: "PATCH",
        headers: {
          Authorization: "Bearer test-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          doubleOptInContent: '{"type":"doc","content":[]}',
        }),
      },
    );

    expect(response.status).toBe(400);
    expect(mockUpdateContactBook).toHaveBeenCalledTimes(1);

    const body = await response.json();
    expect(body).toMatchObject({
      error: {
        code: "BAD_REQUEST",
        message:
          "Double opt-in email content must include the {{doubleOptInUrl}} placeholder",
      },
    });
  });
  it("rejects a domain-restricted API key setting a sender on another domain", async () => {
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
    updateContactBookRoute(app);

    const response = await app.request(
      "http://localhost/api/v1/contactBooks/cb_1",
      {
        method: "PATCH",
        headers: {
          Authorization: "Bearer test-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          doubleOptInFrom: "hello@other.example",
        }),
      },
    );

    expect(response.status).toBe(403);
    expect(mockValidateApiKeyDomainAccess).toHaveBeenCalledWith(
      "hello@other.example",
      1,
      { domainId: 5 },
      mockTx,
    );
    expect(mockUpdateContactBook).not.toHaveBeenCalled();
  });

  it("allows a domain-restricted API key to set a sender on its domain", async () => {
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
    mockUpdateContactBook.mockResolvedValue(
      buildContactBook({ doubleOptInFrom: "hello@example.com" }),
    );

    const app = getApp();
    updateContactBookRoute(app);

    const response = await app.request(
      "http://localhost/api/v1/contactBooks/cb_1",
      {
        method: "PATCH",
        headers: {
          Authorization: "Bearer test-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          doubleOptInFrom: "hello@example.com",
        }),
      },
    );

    expect(response.status).toBe(200);
    expect(mockUpdateContactBook).toHaveBeenCalledWith(
      "cb_1",
      {
        doubleOptInFrom: "hello@example.com",
      },
      mockTx,
    );
  });

  it("does not check sender domain access for unrestricted API keys", async () => {
    mockUpdateContactBook.mockResolvedValue(
      buildContactBook({ doubleOptInFrom: "hello@other.example" }),
    );

    const app = getApp();
    updateContactBookRoute(app);

    const response = await app.request(
      "http://localhost/api/v1/contactBooks/cb_1",
      {
        method: "PATCH",
        headers: {
          Authorization: "Bearer test-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          doubleOptInFrom: "hello@other.example",
        }),
      },
    );

    expect(response.status).toBe(200);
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
      mockGetDoubleOptInFallbackFrom.mockResolvedValue("hello@other.example");
      mockValidateApiKeyDomainAccess.mockRejectedValue(
        new UnsendApiError({
          code: "FORBIDDEN",
          message: "API key does not have access to domain: other.example",
        }),
      );
    });

    function mockExistingBook(
      doubleOptInEnabled: boolean,
      doubleOptInFrom: string | null,
    ) {
      mockDb.contactBook.findUnique.mockResolvedValue(
        buildContactBook({ doubleOptInEnabled, doubleOptInFrom }),
      );
      mockTx.contactBook.findUnique.mockResolvedValue({
        doubleOptInEnabled,
        doubleOptInFrom,
      });
    }

    async function patchBook(body: Record<string, unknown>) {
      const app = getApp();
      updateContactBookRoute(app);

      return app.request("http://localhost/api/v1/contactBooks/cb_1", {
        method: "PATCH",
        headers: {
          Authorization: "Bearer test-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });
    }

    it("rejects enabling double opt-in on a book with no sender", async () => {
      mockExistingBook(false, null);

      const response = await patchBook({ doubleOptInEnabled: true });

      expect(response.status).toBe(403);
      expect(mockValidateApiKeyDomainAccess).toHaveBeenCalledWith(
        "hello@other.example",
        1,
        { domainId: 5 },
        mockTx,
      );
      expect(mockUpdateContactBook).not.toHaveBeenCalled();
    });

    it("rejects changing the content of an enabled book with no sender", async () => {
      mockExistingBook(true, null);

      const response = await patchBook({
        doubleOptInSubject: "Confirm",
        doubleOptInContent: '{"type":"doc","content":[]}',
      });

      expect(response.status).toBe(403);
      expect(mockUpdateContactBook).not.toHaveBeenCalled();
    });

    it("rejects clearing the sender of an enabled book", async () => {
      mockExistingBook(true, "hello@example.com");

      const response = await patchBook({ doubleOptInFrom: null });

      expect(response.status).toBe(403);
      expect(mockValidateApiKeyDomainAccess).toHaveBeenCalledWith(
        "hello@other.example",
        1,
        { domainId: 5 },
        mockTx,
      );
      expect(mockUpdateContactBook).not.toHaveBeenCalled();
    });

    it("allows it when the fallback sender is on the key's domain", async () => {
      mockExistingBook(false, null);
      mockGetDoubleOptInFallbackFrom.mockResolvedValue("hello@example.com");
      mockValidateApiKeyDomainAccess.mockResolvedValue({
        id: 5,
        name: "example.com",
      });
      mockUpdateContactBook.mockResolvedValue(buildContactBook());

      const response = await patchBook({ doubleOptInEnabled: true });

      expect(response.status).toBe(200);
      expect(mockUpdateContactBook).toHaveBeenCalledWith(
        "cb_1",
        {
          doubleOptInEnabled: true,
        },
        mockTx,
      );
    });

    it("does not check updates that leave double opt-in alone", async () => {
      mockExistingBook(true, null);
      mockUpdateContactBook.mockResolvedValue(
        buildContactBook({ name: "Leads" }),
      );

      const response = await patchBook({ name: "Leads" });

      expect(response.status).toBe(200);
      expect(mockGetDoubleOptInFallbackFrom).not.toHaveBeenCalled();
      expect(mockValidateApiKeyDomainAccess).not.toHaveBeenCalled();
    });

    it("does not check disabling double opt-in", async () => {
      mockExistingBook(true, null);
      mockUpdateContactBook.mockResolvedValue(
        buildContactBook({ doubleOptInEnabled: false }),
      );

      const response = await patchBook({ doubleOptInEnabled: false });

      expect(response.status).toBe(200);
      expect(mockGetDoubleOptInFallbackFrom).not.toHaveBeenCalled();
      expect(mockValidateApiKeyDomainAccess).not.toHaveBeenCalled();
    });
    it("checks the settings read under the row lock, not the earlier read", async () => {
      // The book changed between the initial lookup and the locked read.
      mockDb.contactBook.findUnique.mockResolvedValue(
        buildContactBook({
          doubleOptInEnabled: true,
          doubleOptInFrom: "hello@example.com",
        }),
      );
      mockTx.contactBook.findUnique.mockResolvedValue({
        doubleOptInEnabled: false,
        doubleOptInFrom: null,
      });

      const response = await patchBook({ doubleOptInEnabled: true });

      expect(response.status).toBe(403);
      expect(mockTx.$queryRaw).toHaveBeenCalledTimes(1);
      expect(mockTx.$queryRaw.mock.calls[0]?.[0].join("")).toContain(
        "FOR UPDATE",
      );
      expect(mockTx.$queryRaw.mock.calls[0]?.slice(1)).toEqual(["cb_1"]);
      expect(mockTx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
        mockTx.contactBook.findUnique.mock.invocationCallOrder[0]!,
      );
      expect(mockTx.contactBook.findUnique).toHaveBeenCalledWith({
        where: { id: "cb_1", teamId: 1 },
        select: { doubleOptInEnabled: true, doubleOptInFrom: true },
      });
      expect(mockGetDoubleOptInFallbackFrom).toHaveBeenCalledWith(1, mockTx);
      expect(mockValidateApiKeyDomainAccess).toHaveBeenCalledWith(
        "hello@other.example",
        1,
        { domainId: 5 },
        mockTx,
      );
      expect(mockUpdateContactBook).not.toHaveBeenCalled();
    });
  });
});
