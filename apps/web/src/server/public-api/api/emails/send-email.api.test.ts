import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockGetTeamFromToken,
  mockRedis,
  mockDb,
  mockValidateApiKeyDomainAccess,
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
  validateDomainFromEmail: vi.fn(),
}));

vi.mock("~/server/service/suppression-service", () => ({
  SuppressionService: {
    checkMultipleEmails: vi.fn().mockResolvedValue({}),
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
import { inlineImage, ordinaryPdf } from "~/test/fixtures/inline-attachments";

const payload = {
  to: "user@example.com",
  from: "hello@example.com",
  subject: "Report",
  html: '<img src="cid:banner">',
};

function post(app: ReturnType<typeof getApp>, path: string, body: unknown) {
  return app.request(path, {
    method: "POST",
    headers: {
      Authorization: "Bearer test-key",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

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

  it.each([
    ["empty ID", [{ ...inlineImage, contentId: "" }], [0, "contentId"]],
    [
      "CID prefix",
      [{ ...inlineImage, contentId: "cid:banner" }],
      [0, "contentId"],
    ],
    [
      "angle brackets",
      [{ ...inlineImage, contentId: "<banner>" }],
      [0, "contentId"],
    ],
    [
      "line break in ID",
      [{ ...inlineImage, contentId: "banner\r\n" }],
      [0, "contentId"],
    ],
    [
      "spaces in ID",
      [{ ...inlineImage, contentId: "my banner" }],
      [0, "contentId"],
    ],
    [
      "missing domain",
      [{ ...inlineImage, contentId: "banner@" }],
      [0, "contentId"],
    ],
    [
      "multiple domains",
      [{ ...inlineImage, contentId: "banner@a@b" }],
      [0, "contentId"],
    ],
    ["duplicate IDs", [inlineImage, inlineImage], [1, "contentId"]],
    [
      "inline without ID",
      [{ ...inlineImage, contentId: undefined }],
      [0, "contentDisposition"],
    ],
    [
      "attachment with ID",
      [{ ...inlineImage, contentDisposition: "attachment" }],
      [0, "contentDisposition"],
    ],
    [
      "unknown disposition",
      [{ ...ordinaryPdf, contentDisposition: "download" }],
      [0, "contentDisposition"],
    ],
    [
      "unsafe type",
      [
        {
          ...inlineImage,
          filename: "banner.svg",
          contentType: "image/svg+xml",
        },
      ],
      [0, "contentType"],
    ],
    [
      "type parameters",
      [{ ...inlineImage, contentType: "image/png; charset=utf-8" }],
      [0, "contentType"],
    ],
    [
      "conflicting type",
      [{ ...inlineImage, contentType: "image/jpeg" }],
      [0, "contentType"],
    ],
    [
      "missing image type",
      [{ ...inlineImage, filename: "banner", contentType: undefined }],
      [0, "contentType"],
    ],
    [
      "bad ordinary type",
      [{ ...ordinaryPdf, contentType: "application/pdf\r\n" }],
      [0, "contentType"],
    ],
    [
      "control in filename",
      [{ ...ordinaryPdf, filename: "report\u0000.pdf" }],
      [0, "filename"],
    ],
    ["empty file", [{ ...ordinaryPdf, content: "" }], [0, "content"]],
    ["11 files", Array.from({ length: 11 }, () => ordinaryPdf), []],
  ] as const)(
    "rejects %s before writing or queueing either request",
    async (_name, attachments, issuePath) => {
      const app = getApp();
      sendEmail(app);
      sendBatch(app);
      const email = { ...payload, attachments };

      const single = await post(app, "/api/v1/emails", email);
      expect(single.status).toBe(400);
      expect(await single.json()).toMatchObject({
        success: false,
        error: {
          issues: [
            expect.objectContaining({ path: ["attachments", ...issuePath] }),
          ],
        },
      });

      const batch = await post(app, "/api/v1/emails/batch", [email]);
      expect(batch.status).toBe(400);
      expect(await batch.json()).toMatchObject({
        success: false,
        error: {
          issues: [
            expect.objectContaining({ path: [0, "attachments", ...issuePath] }),
          ],
        },
      });
      expect(mockDb.email.create).not.toHaveBeenCalled();
      expect(mockQueueEmail).not.toHaveBeenCalled();
      expect(mockQueueBulk).not.toHaveBeenCalled();
    },
  );

  it("rejects a 101-email batch before writing or queueing", async () => {
    const app = getApp();
    sendBatch(app);
    const response = await post(
      app,
      "/api/v1/emails/batch",
      Array.from({ length: 101 }, () => payload),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      success: false,
      error: {
        issues: [expect.objectContaining({ code: "too_big", maximum: 100 })],
      },
    });
    expect(mockDb.email.create).not.toHaveBeenCalled();
    expect(mockQueueBulk).not.toHaveBeenCalled();
  });
});
