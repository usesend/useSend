import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Processor } from "bullmq";
import { addCampaignPreview } from "~/server/utils/email-content";

const {
  mockDb,
  mockLogger,
  mockQueueAdd,
  mockQueueAddBulk,
  mockSendRawEmail,
  mockCheckEmailLimit,
  workers,
} = vi.hoisted(() => ({
  mockDb: {
    sesSetting: { findMany: vi.fn() },
    email: { findUnique: vi.fn(), update: vi.fn() },
    emailEvent: { create: vi.fn() },
    domain: { findUnique: vi.fn() },
    contact: { findUnique: vi.fn() },
  },
  mockLogger: {
    debug: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  },
  mockQueueAdd: vi.fn(),
  mockQueueAddBulk: vi.fn(async () => []),
  mockSendRawEmail: vi.fn(),
  mockCheckEmailLimit: vi.fn(),
  workers: [] as Array<{
    name: string;
    processor: Processor;
    opts: any;
  }>,
}));

vi.mock("bullmq", () => ({
  UnrecoverableError: class UnrecoverableError extends Error {},
  Queue: class {
    public name: string;
    public add = mockQueueAdd;
    public addBulk = mockQueueAddBulk;
    constructor(name: string) {
      this.name = name;
    }
  },
  Worker: class {
    public close = vi.fn(async () => undefined);
    constructor(name: string, processor: Processor, opts: any) {
      workers.push({ name, processor, opts });
    }
  },
}));

vi.mock("~/server/db", () => ({ db: mockDb }));
vi.mock("~/server/logger/log", () => ({ logger: mockLogger }));
vi.mock("~/server/redis", () => ({
  getRedis: () => ({}),
  BULL_PREFIX: "test",
}));
vi.mock("~/server/aws/ses", () => ({ sendRawEmail: mockSendRawEmail }));
vi.mock("~/server/service/ses-settings-service", () => ({
  SesSettingsService: {
    getSetting: async () => ({
      configGeneral: "general",
      configClick: "click",
      configOpen: "open",
      configFull: "full",
    }),
  },
}));
vi.mock("~/server/service/limit-service", () => ({
  LimitService: { checkEmailLimit: mockCheckEmailLimit },
}));
vi.mock("~/server/queue/bullmq-context", () => ({
  createWorkerHandler: (handler: any) => handler,
}));
vi.mock("~/env", () => ({
  env: { AWS_DEFAULT_REGION: "us-east-1" },
}));

import { UnrecoverableError } from "bullmq";
import { EmailQueueService, ThrottledSendError } from "./email-queue-service";

const email = {
  id: "email-1",
  teamId: 7,
  domainId: null,
  to: ["someone@example.com"],
  from: "Sender <sender@example.com>",
  subject: "Hello",
  html: "<p>Hello</p>",
  text: "Hello",
  replyTo: null,
  cc: [],
  bcc: [],
  attachments: null,
  headers: null,
  campaignId: null,
  contactId: null,
  inReplyToId: null,
};

// what the AWS SDK throws when SES refuses a send for the account send rate
const throttleError = Object.assign(
  new Error("Maximum sending rate exceeded."),
  { name: "TooManyRequestsException", $retryable: { throttling: true } },
);

// a transient server-side failure the SDK marks retryable
const transientError = Object.assign(new Error("Service Unavailable"), {
  name: "ServiceUnavailableException",
  $retryable: { errorType: "TRANSIENT" },
  $metadata: { httpStatusCode: 503 },
});

// a terminal failure: SES rejected the message
const terminalError = Object.assign(
  new Error("Email address is not verified."),
  { name: "MessageRejected", $metadata: { httpStatusCode: 400 } },
);

function resetQueues() {
  workers.length = 0;
  EmailQueueService.transactionalQueue.clear();
  EmailQueueService.marketingQueue.clear();
  (EmailQueueService as any).transactionalWorker.clear();
  (EmailQueueService as any).marketingWorker.clear();
  (EmailQueueService as any).initialized = false;
}

describe("EmailQueueService job options", () => {
  beforeEach(() => {
    resetQueues();
  });

  it("queues every email with retries and backoff", async () => {
    mockDb.sesSetting.findMany.mockResolvedValue([]);
    EmailQueueService.initializeQueue("us-east-1", 14, 100);

    await EmailQueueService.queueEmail("email-1", 7, "us-east-1", true);
    await EmailQueueService.queueBulk([
      {
        emailId: "email-2",
        teamId: 7,
        region: "us-east-1",
        transactional: false,
      },
    ]);

    const retryOptions = {
      attempts: 3,
      backoff: { type: "exponential", delay: 5_000, jitter: 0.5 },
    };
    expect(mockQueueAdd).toHaveBeenCalledWith(
      "email-1",
      expect.objectContaining({ emailId: "email-1" }),
      expect.objectContaining({ jobId: "email-1", ...retryOptions }),
    );
    expect(mockQueueAddBulk).toHaveBeenCalledWith([
      expect.objectContaining({
        opts: expect.objectContaining({ jobId: "email-2", ...retryOptions }),
      }),
    ]);
  });
});

describe("EmailQueueService send retries", () => {
  beforeEach(() => {
    resetQueues();
    mockDb.email.findUnique.mockResolvedValue(email);
    mockCheckEmailLimit.mockResolvedValue({ isLimitReached: false });
    EmailQueueService.initializeQueue("us-east-1", 14, 100);
  });

  function process(job: {
    attemptsMade: number;
    attempts: number;
    content?: { text?: string; html?: string };
  }) {
    const worker = workers.find((w) => w.name === "us-east-1-transaction")!;
    return worker.processor({
      id: email.id,
      data: {
        emailId: email.id,
        timestamp: Date.now(),
        teamId: email.teamId,
        content: job.content,
      },
      attemptsMade: job.attemptsMade,
      opts: { attempts: job.attempts },
    } as unknown as Parameters<Processor>[0]);
  }

  it("checks all parsed To, CC and BCC mailboxes for the member exemption", async () => {
    mockDb.email.findUnique.mockResolvedValueOnce({
      ...email,
      to: ['"Member, Team" <member@example.com>'],
      cc: ["Team: a@external.test, b@external.test;"],
      bcc: ["Other <c@external.test>"],
    });
    mockCheckEmailLimit.mockResolvedValueOnce({ isLimitReached: true });
    await process({ attemptsMade: 0, attempts: 3 });
    expect(mockCheckEmailLimit).toHaveBeenCalledWith(
      7,
      [
        "member@example.com",
        "a@external.test",
        "b@external.test",
        "c@external.test",
      ],
      { id: email.id, recipients: 4 },
    );
    expect(mockSendRawEmail).not.toHaveBeenCalled();
  });
  it("throws a throttled send back to the queue while attempts remain", async () => {
    mockSendRawEmail.mockRejectedValueOnce(throttleError);

    await expect(
      process({ attemptsMade: 0, attempts: 3 }),
    ).rejects.toBeInstanceOf(ThrottledSendError);

    // not failed: the job's backoff retries it
    expect(mockDb.emailEvent.create).not.toHaveBeenCalled();
    expect(mockDb.email.update).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ emailId: email.id, attempt: 1, attempts: 3 }),
      expect.stringContaining("retry"),
    );
  });

  it("doesn't retry a server error or dropped connection: SES may have accepted it", async () => {
    // A retry could send the customer's email twice (SES has no idempotency
    // key), so these are recorded as failed, as before.
    mockSendRawEmail.mockRejectedValueOnce(transientError);

    await expect(
      process({ attemptsMade: 0, attempts: 3 }),
    ).resolves.toBeUndefined();
    expect(mockDb.email.update).toHaveBeenCalledWith({
      where: { id: email.id },
      data: { latestStatus: "FAILED" },
    });

    vi.clearAllMocks();
    mockDb.email.findUnique.mockResolvedValue(email);
    mockCheckEmailLimit.mockResolvedValue({ isLimitReached: false });
    const dropped = Object.assign(new Error("socket hang up"), {
      name: "TimeoutError",
      $retryable: { throttling: false },
    });
    mockSendRawEmail.mockRejectedValueOnce(dropped);
    await expect(
      process({ attemptsMade: 0, attempts: 3 }),
    ).resolves.toBeUndefined();
    expect(mockDb.email.update).toHaveBeenCalledWith({
      where: { id: email.id },
      data: { latestStatus: "FAILED" },
    });
  });

  it("records FAILED when a retryable send is on its last attempt", async () => {
    mockSendRawEmail.mockRejectedValueOnce(throttleError);

    await expect(
      process({ attemptsMade: 2, attempts: 3 }),
    ).resolves.toBeUndefined();

    expect(mockDb.emailEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        emailId: email.id,
        status: "FAILED",
        data: { error: throttleError.toString() },
      }),
    });
    expect(mockDb.email.update).toHaveBeenCalledWith({
      where: { id: email.id },
      data: { latestStatus: "FAILED" },
    });
  });

  it("never retries when SES accepted the email but saving that failed", async () => {
    mockSendRawEmail.mockResolvedValueOnce("ses-message-id");
    mockDb.email.update.mockRejectedValue(new Error("db down"));
    mockDb.emailEvent.create.mockRejectedValue(new Error("db down"));

    const outcome = process({ attemptsMade: 0, attempts: 3 });
    // Unrecoverable: the queue fails the job instead of sending it again.
    await expect(outcome).rejects.toBeInstanceOf(UnrecoverableError);
    expect(mockSendRawEmail).toHaveBeenCalledTimes(1);
  });

  it("records FAILED at once for a terminal error", async () => {
    mockSendRawEmail.mockRejectedValueOnce(terminalError);

    await expect(
      process({ attemptsMade: 0, attempts: 3 }),
    ).resolves.toBeUndefined();

    expect(mockDb.emailEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: "FAILED" }),
    });
    expect(mockDb.email.update).toHaveBeenCalledWith({
      where: { id: email.id },
      data: { latestStatus: "FAILED" },
    });
  });

  it.each([null, "Old queued preview"])(
    "sends and stores full campaign text even when the queued text is %s",
    async (text) => {
      const url =
        "https://example.test/unsubscribe?id=contact-campaign&hash=abc";
      const html = addCampaignPreview(
        `<body><p>Hello Ada</p><p>Here is your update.</p><a href="${url}">Unsubscribe</a></body>`,
        "Inbox preview",
      );
      expect(html).toMatch(/^<body><div data-usesend-preview/);
      mockDb.email.findUnique.mockResolvedValue({
        ...email,
        campaignId: "campaign",
        contactId: "contact",
        html,
        text,
      });
      mockSendRawEmail.mockResolvedValueOnce("ses-message-id");

      await process({ attemptsMade: 0, attempts: 3 });

      const sent = mockSendRawEmail.mock.calls[0]![0];
      expect(sent.html).toBe(html);
      expect(sent.text).toMatch(/^Hello Ada/);
      expect(sent.text).toContain("Here is your update.");
      expect(sent.text).toContain(url);
      expect(sent.text).not.toContain("preview");
      expect(mockDb.email.update).toHaveBeenCalledWith({
        where: { id: email.id },
        data: expect.objectContaining({ text: sent.text }),
      });
    },
  );

  it("omits remote and inline images while keeping the unsubscribe href in campaign text", async () => {
    const url = "https://example.test/unsubscribe?id=contact-campaign&hash=abc";
    const html = `<p>Weekly news</p>
      <img src="https://example.test/banner.png" alt="Banner">
      <img src="data:image/png;base64,QUJDRA==" alt="Logo">
      <a href="${url}">Unsubscribe</a>`;
    mockDb.email.findUnique.mockResolvedValue({
      ...email,
      campaignId: "campaign",
      html,
      text: null,
    });
    await process({ attemptsMade: 0, attempts: 3 });
    const sent = mockSendRawEmail.mock.calls[0]![0];
    expect(sent.html).toBe(html);
    expect(sent.text).toContain("Weekly news");
    expect(sent.text).toContain(url);
    expect(sent.text).not.toMatch(/banner|logo|data:image|base64|QUJDRA==/i);
  });

  it("preserves explicit transactional text", async () => {
    mockDb.email.findUnique.mockResolvedValue({
      ...email,
      text: "Custom copy",
    });
    await process({ attemptsMade: 0, attempts: 3 });
    expect(mockSendRawEmail).toHaveBeenCalledWith(
      expect.objectContaining({ text: "Custom copy", html: email.html }),
    );
  });

  it("records the SES message id on a successful send", async () => {
    mockSendRawEmail.mockResolvedValueOnce("ses-message-id");

    await process({ attemptsMade: 0, attempts: 3 });

    expect(mockDb.email.update).toHaveBeenCalledWith({
      where: { id: email.id },
      data: {
        sesEmailId: "ses-message-id",
        text: email.text,
        attachments: null,
        headers: null,
      },
    });
    expect(mockDb.emailEvent.create).not.toHaveBeenCalled();
  });

  it.each([
    { queueOnly: true, openTracking: true, expected: "open" },
    { queueOnly: true, openTracking: false, expected: "general" },
    { queueOnly: false, openTracking: true, expected: "full" },
    { queueOnly: false, openTracking: false, expected: "click" },
  ])(
    "uses the $expected SES configuration on a click-tracking domain (queueOnly=$queueOnly, openTracking=$openTracking)",
    async ({ queueOnly, openTracking, expected }) => {
      mockDb.domain.findUnique.mockResolvedValue({
        region: "us-east-1",
        clickTracking: true,
        openTracking,
      });
      mockDb.email.findUnique.mockResolvedValue({
        ...email,
        domainId: 1,
        ...(queueOnly && { html: null, text: null }),
      });
      mockSendRawEmail.mockResolvedValueOnce("ses-message-id");

      await process({
        attemptsMade: 0,
        attempts: 3,
        content: queueOnly
          ? { html: '<a href="https://example.com/invite">Join</a>' }
          : undefined,
      });

      expect(mockSendRawEmail).toHaveBeenCalledWith(
        expect.objectContaining({ configurationSetName: expected }),
      );
    },
  );

  it("sends a body that came with the job and doesn't store it", async () => {
    mockDb.email.findUnique.mockResolvedValue({
      ...email,
      html: null,
      text: null,
    });
    mockSendRawEmail.mockResolvedValueOnce("ses-message-id");

    await process({
      attemptsMade: 0,
      attempts: 3,
      content: { text: "Your code: ABC123", html: "<p>ABC123</p>" },
    });

    expect(mockSendRawEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "Your code: ABC123",
        html: "<p>ABC123</p>",
      }),
    );
    expect(mockDb.email.update).toHaveBeenCalledWith({
      where: { id: email.id },
      data: {
        sesEmailId: "ses-message-id",
        attachments: null,
        headers: null,
      },
    });
  });
});
