import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetTeamFromToken,
  mockRedis,
  mockDb,
  mockValidateApiKeyDomainAccess,
  mockValidateDomainFromEmail,
  mockCheckMultipleEmails,
  mockQueueEmail,
  mockQueueBulk,
} = vi.hoisted(() => ({
  mockGetTeamFromToken: vi.fn(),
  mockRedis: {
    incr: vi.fn(),
    expire: vi.fn(),
    ttl: vi.fn(),
  },
  mockDb: {
    apiKey: {
      findUnique: vi.fn(),
    },
    template: {
      findUnique: vi.fn(),
    },
    email: {
      create: vi.fn(),
    },
  },
  mockValidateApiKeyDomainAccess: vi.fn(),
  mockValidateDomainFromEmail: vi.fn(),
  mockCheckMultipleEmails: vi.fn(),
  mockQueueEmail: vi.fn(),
  mockQueueBulk: vi.fn(),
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

vi.mock("~/server/service/domain-service", () => ({
  validateApiKeyDomainAccess: mockValidateApiKeyDomainAccess,
  validateDomainFromEmail: mockValidateDomainFromEmail,
}));

vi.mock("~/server/service/suppression-service", () => ({
  SuppressionService: {
    checkMultipleEmails: mockCheckMultipleEmails,
  },
}));

vi.mock("~/server/service/email-queue-service", () => ({
  EmailQueueService: {
    queueEmail: mockQueueEmail,
    queueBulk: mockQueueBulk,
  },
}));

vi.mock("~/server/service/idempotency-service", () => ({
  IdempotencyService: {
    withIdempotency: ({ operation }: { operation: () => Promise<unknown> }) =>
      operation(),
  },
}));

import { getApp } from "~/server/public-api/hono";
import sendEmail from "~/server/public-api/api/emails/send-email";
import sendBatch from "~/server/public-api/api/emails/batch-email";

describe("POST /v1/emails", () => {
  beforeEach(() => {
    mockGetTeamFromToken.mockReset();
    mockRedis.incr.mockReset();
    mockRedis.expire.mockReset();
    mockRedis.ttl.mockReset();
    mockDb.apiKey.findUnique.mockReset();
    mockDb.template.findUnique.mockReset();
    mockDb.email.create.mockReset();
    mockValidateApiKeyDomainAccess.mockReset();
    mockValidateDomainFromEmail.mockReset();
    mockCheckMultipleEmails.mockReset();
    mockCheckMultipleEmails.mockResolvedValue({});
    mockQueueEmail.mockReset();
    mockQueueBulk.mockReset();

    mockGetTeamFromToken.mockResolvedValue({
      id: 1,
      apiRateLimit: 20,
      apiKeyId: 11,
      apiKey: { domainId: null },
    });

    mockRedis.incr.mockResolvedValue(1);
    mockRedis.expire.mockResolvedValue(1);
    mockRedis.ttl.mockResolvedValue(1);

    mockDb.apiKey.findUnique.mockResolvedValue({ id: 11, domain: null });
    mockValidateApiKeyDomainAccess.mockResolvedValue({
      id: 10,
      region: "us-east-1",
    });
    mockValidateDomainFromEmail.mockResolvedValue({
      id: 10,
      region: "us-east-1",
    });
  });

  it("returns 404 for a template outside the caller's team", async () => {
    mockDb.template.findUnique.mockResolvedValue(null);

    const app = getApp();
    sendEmail(app);

    const response = await app.request("http://localhost/api/v1/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        to: "user@example.com",
        from: "hello@example.com",
        subject: "Own subject",
        html: "<p>Own body</p>",
        templateId: "tpl_other_team",
      }),
    });

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      error: {
        code: "NOT_FOUND",
        message: "Template not found",
      },
    });
    expect(mockDb.template.findUnique).toHaveBeenCalledWith({
      where: { id: "tpl_other_team", teamId: 1 },
    });
    expect(mockDb.email.create).not.toHaveBeenCalled();
    expect(mockQueueEmail).not.toHaveBeenCalled();
  });

  it("accepts a template-only payload without explicit subject, text, or html", async () => {
    mockDb.template.findUnique.mockResolvedValue({
      id: "tpl_welcome",
      teamId: 1,
      subject: "Welcome {{name}}",
      content: JSON.stringify({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Hello " },
              { type: "variable", attrs: { id: "name" } },
            ],
          },
        ],
      }),
    });
    mockDb.email.create.mockResolvedValue({ id: "email_tpl_1" });

    const app = getApp();
    sendEmail(app);

    const response = await app.request("http://localhost/api/v1/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        to: "user@example.com",
        from: "hello@example.com",
        templateId: "tpl_welcome",
        variables: { name: "Ada" },
      }),
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ emailId: "email_tpl_1" });
    expect(mockDb.email.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          subject: "Welcome Ada",
          html: expect.stringContaining("Hello Ada"),
        }),
      }),
    );
    expect(mockQueueEmail).toHaveBeenCalledTimes(1);
  });

  it("accepts non-template text-only and html-only payloads and rejects missing body", async () => {
    mockDb.email.create
      .mockResolvedValueOnce({ id: "email_text_1" })
      .mockResolvedValueOnce({ id: "email_html_1" });

    const app = getApp();
    sendEmail(app);

    const textRes = await app.request("http://localhost/api/v1/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        to: "user@example.com",
        from: "hello@example.com",
        subject: "Plain text",
        text: "Hello text",
      }),
    });
    expect(textRes.status).toBe(200);

    const htmlRes = await app.request("http://localhost/api/v1/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        to: "user@example.com",
        from: "hello@example.com",
        subject: "HTML only",
        html: "<p>Hello html</p>",
      }),
    });
    expect(htmlRes.status).toBe(200);

    const missingBodyRes = await app.request("http://localhost/api/v1/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        to: "user@example.com",
        from: "hello@example.com",
        subject: "Missing body",
      }),
    });
    expect(missingBodyRes.status).toBe(400);
    expect(mockDb.email.create).toHaveBeenCalledTimes(2);
    expect(mockQueueEmail).toHaveBeenCalledTimes(2);
  });

  it.each([
    null,
    "",
    "{}",
    "[1]",
    JSON.stringify({ type: "doc" }),
    JSON.stringify({ type: "doc", content: [] }),
    JSON.stringify({
      type: "doc",
      content: [{ type: "paragraph", attrs: { textAlign: null } }],
    }),
    JSON.stringify({
      type: "doc",
      content: [{ type: "paragraph", text: "Ignored" }],
    }),
  ])(
    "rejects a template-only payload when template content is empty (%j)",
    async (emptyContent) => {
      mockDb.template.findUnique.mockResolvedValue({
        id: "tpl_empty",
        teamId: 1,
        subject: "Draft subject",
        content: emptyContent,
      });

      const app = getApp();
      sendEmail(app);

      const response = await app.request("http://localhost/api/v1/emails", {
        method: "POST",
        headers: {
          Authorization: "Bearer test-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          to: "user@example.com",
          from: "hello@example.com",
          templateId: "tpl_empty",
        }),
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: {
          code: "BAD_REQUEST",
          message: "Either text or html is required",
        },
      });
      expect(mockDb.email.create).not.toHaveBeenCalled();
      expect(mockQueueEmail).not.toHaveBeenCalled();
    },
  );

  it("handles template-only payloads in POST /v1/emails/batch and rejects empty templates", async () => {
    mockDb.template.findUnique.mockResolvedValueOnce({
      id: "tpl_welcome",
      teamId: 1,
      subject: "Welcome {{name}}",
      content: JSON.stringify({
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Hello " },
              { type: "variable", attrs: { id: "name" } },
            ],
          },
        ],
      }),
    });
    mockDb.email.create.mockResolvedValueOnce({ id: "email_batch_tpl_1" });

    const app = getApp();
    sendEmail(app);
    sendBatch(app);

    const okRes = await app.request("http://localhost/api/v1/emails/batch", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        {
          to: "user@example.com",
          from: "hello@example.com",
          templateId: "tpl_welcome",
          variables: { name: "Ada" },
        },
      ]),
    });

    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({
      data: [{ emailId: "email_batch_tpl_1" }],
    });
    expect(mockDb.email.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          subject: "Welcome Ada",
          html: expect.stringContaining("Hello Ada"),
        }),
      }),
    );
    expect(mockQueueBulk).toHaveBeenCalledTimes(1);

    mockDb.email.create.mockClear();
    mockQueueBulk.mockClear();
    mockCheckMultipleEmails.mockResolvedValue({ "suppressed@example.com": true });
    mockDb.template.findUnique
      .mockResolvedValueOnce({
        id: "tpl_welcome",
        teamId: 1,
        subject: "Welcome {{name}}",
        content: JSON.stringify({
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Hi" }] }],
        }),
      })
      .mockResolvedValueOnce({
        id: "tpl_cleared",
        teamId: 1,
        subject: "Cleared editor",
        content: JSON.stringify({
          type: "doc",
          content: [{ type: "paragraph", attrs: { textAlign: null } }],
        }),
      });

    const badRes = await app.request("http://localhost/api/v1/emails/batch", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify([
        {
          to: "suppressed@example.com",
          from: "hello@example.com",
          templateId: "tpl_welcome",
        },
        {
          to: "user@example.com",
          from: "hello@example.com",
          templateId: "tpl_cleared",
        },
      ]),
    });

    expect(badRes.status).toBe(400);
    expect(mockDb.email.create).not.toHaveBeenCalled();
    expect(mockQueueBulk).not.toHaveBeenCalled();

    // Caller-supplied html is preserved when a cleared-editor template is used
    mockCheckMultipleEmails.mockResolvedValue({});
    mockDb.template.findUnique.mockResolvedValueOnce({
      id: "tpl_cleared",
      teamId: 1,
      subject: "Cleared subject",
      content: JSON.stringify({
        type: "doc",
        content: [{ type: "paragraph", attrs: { textAlign: null } }],
      }),
    });
    mockDb.email.create.mockResolvedValueOnce({ id: "email_fallback_1" });

    const fallbackRes = await app.request("http://localhost/api/v1/emails", {
      method: "POST",
      headers: {
        Authorization: "Bearer test-key",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        to: "user@example.com",
        from: "hello@example.com",
        templateId: "tpl_cleared",
        html: "<p>Caller HTML</p>",
      }),
    });

    expect(fallbackRes.status).toBe(200);
    expect(mockDb.email.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          subject: "Cleared subject",
          html: "<p>Caller HTML</p>",
        }),
      }),
    );
  });
});
