import { describe, expect, it, vi } from "vitest";

const s3Send = vi.hoisted(() => vi.fn());

vi.mock("@aws-sdk/client-s3", () => ({
  S3Client: class {
    send = s3Send;
  },
  GetObjectCommand: class {
    constructor(public input: unknown) {}
  },
  PutObjectCommand: class {
    constructor(public input: unknown) {}
  },
}));

vi.mock("~/env", () => ({
  env: {
    AWS_DEFAULT_REGION: "ap-south-1",
    SES_INBOUND_BUCKET: "usesend-inbound-test",
    SES_INBOUND_TOPIC_ARN: "arn:aws:sns:ap-south-1:1:usesend-inbound",
  },
}));

vi.mock("~/server/db", () => ({
  db: {
    domain: { findMany: vi.fn().mockResolvedValue([]) },
    inboundEmail: { create: vi.fn() },
  },
}));

vi.mock("~/server/service/webhook-service", () => ({
  WebhookService: { emit: vi.fn().mockResolvedValue(undefined) },
}));

import { db } from "~/server/db";
import { WebhookService } from "~/server/service/webhook-service";
import {
  storeInboundNotification,
  type SesInboundNotification,
} from "~/server/service/inbound-email-service";

function notification(
  overrides: Partial<SesInboundNotification["receipt"]> = {},
  bucket = "usesend-inbound-test",
): SesInboundNotification {
  return {
    notificationType: "Received",
    mail: {
      messageId: "msg-1",
      source: "sender@example.com",
      destination: ["support@app.hireg.ai"],
    },
    receipt: {
      action: { type: "S3", bucketName: bucket, objectKey: "inbound/msg-1" },
      ...overrides,
    },
  };
}

function mockS3Object(mime: string) {
  s3Send.mockResolvedValueOnce({
    Body: {
      transformToByteArray: async () => new Uint8Array(Buffer.from(mime)),
    },
  });
}

const calendarReplyMime = [
  "From: Guest <guest@example.com>",
  "To: host@app.hireg.ai",
  "Subject: Accepted: Standup",
  "Date: Tue, 1 Dec 2026 10:00:00 +0000",
  "Message-ID: <reply-1@example.com>",
  "MIME-Version: 1.0",
  'Content-Type: multipart/mixed; boundary="BOUND"',
  "",
  "--BOUND",
  "Content-Type: text/plain; charset=utf-8",
  "",
  "Guest has accepted this invitation.",
  "--BOUND",
  'Content-Type: text/calendar; method=REPLY; charset=utf-8',
  "",
  "BEGIN:VCALENDAR",
  "METHOD:REPLY",
  "BEGIN:VEVENT",
  "UID:standup-123@example.com",
  "ATTENDEE;PARTSTAT=ACCEPTED;CN=Guest:mailto:guest@example.com",
  "END:VEVENT",
  "END:VCALENDAR",
  "--BOUND--",
  "",
].join("\r\n");

describe("storeInboundNotification", () => {
  it("ignores a bucket that is not the configured inbound bucket", async () => {
    const result = await storeInboundNotification(
      notification({}, "some-other-bucket"),
    );
    expect(result).toEqual({
      status: "ignored",
      reason: "unexpected bucket",
    });
    expect(db.domain.findMany).not.toHaveBeenCalled();
  });

  it("ignores messages that failed the spam check", async () => {
    const result = await storeInboundNotification(
      notification({ spamVerdict: { status: "FAIL" } }),
    );
    expect(result).toEqual({
      status: "ignored",
      reason: "failed spam or virus check",
    });
    expect(db.domain.findMany).not.toHaveBeenCalled();
  });

  it("ignores messages that failed the virus check", async () => {
    const result = await storeInboundNotification(
      notification({ virusVerdict: { status: "FAIL" } }),
    );
    expect(result.status).toBe("ignored");
    expect(db.domain.findMany).not.toHaveBeenCalled();
  });

  it("ignores receipt actions other than S3", async () => {
    const result = await storeInboundNotification({
      ...notification(),
      receipt: { action: { type: "SNS" } },
    });
    expect(result.status).toBe("ignored");
  });

  it("ignores mail when no verified domain matches", async () => {
    vi.mocked(db.domain.findMany).mockResolvedValueOnce([]);
    const result = await storeInboundNotification(notification());
    expect(result).toEqual({
      status: "ignored",
      reason: "no verified domain for recipients",
    });
  });

  it("stores an RSVP reply and emits email.received", async () => {
    vi.mocked(db.domain.findMany).mockResolvedValueOnce([
      { id: 3, teamId: 7 },
    ] as never);
    vi.mocked(db.inboundEmail.create).mockResolvedValueOnce({ id: 42 } as never);
    mockS3Object(calendarReplyMime);

    const result = await storeInboundNotification(notification());

    expect(result).toEqual({ status: "stored", count: 1 });
    expect(db.inboundEmail.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        teamId: 7,
        domainId: 3,
        subject: "Accepted: Standup",
        calendarMethod: "REPLY",
        rsvpStatus: "accepted",
        rsvpAttendee: "guest@example.com",
        eventUid: "standup-123@example.com",
      }),
      include: expect.anything(),
    });
    expect(WebhookService.emit).toHaveBeenCalledWith(
      7,
      "email.received",
      expect.objectContaining({
        id: 42,
        domainId: 3,
        rsvp: expect.objectContaining({ status: "accepted" }),
      }),
      { domainId: 3 },
    );
    expect(WebhookService.emit).toHaveBeenCalledWith(
      7,
      "email.rsvp",
      expect.objectContaining({
        id: 42,
        rsvp: expect.objectContaining({
          status: "accepted",
          attendee: "guest@example.com",
        }),
      }),
      { domainId: 3 },
    );
  });

  it("stores a plain message with no RSVP fields", async () => {
    vi.mocked(db.domain.findMany).mockResolvedValueOnce([
      { id: 3, teamId: 7 },
    ] as never);
    vi.mocked(db.inboundEmail.create).mockResolvedValueOnce({ id: 43 } as never);
    mockS3Object(
      [
        "From: a@example.com",
        "To: support@app.hireg.ai",
        "Subject: Hi",
        "Content-Type: text/plain; charset=utf-8",
        "",
        "Just a note.",
        "",
      ].join("\r\n"),
    );

    await storeInboundNotification(notification());

    expect(db.inboundEmail.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ rsvpStatus: null, calendarMethod: null }),
      include: expect.anything(),
    });
    expect(WebhookService.emit).toHaveBeenCalledWith(
      7,
      "email.received",
      expect.objectContaining({ rsvp: null }),
      { domainId: 3 },
    );
    expect(WebhookService.emit).not.toHaveBeenCalledWith(
      7,
      "email.rsvp",
      expect.anything(),
      expect.anything(),
    );
  });

  it("stores file attachments in S3 and skips inline images", async () => {
    s3Send.mockClear();
    vi.mocked(db.domain.findMany).mockResolvedValueOnce([
      { id: 3, teamId: 7 },
    ] as never);
    vi.mocked(db.inboundEmail.create).mockResolvedValueOnce({
      id: 44,
      attachments: [
        { id: 9, filename: "Resume.pdf", contentType: "application/pdf", size: 9 },
      ],
    } as never);
    mockS3Object(
      [
        "From: Candidate <cand@example.com>",
        "To: apply-acme@app.hireg.ai",
        "Subject: Application for Engineer",
        "Message-ID: <app-1@example.com>",
        'Content-Type: multipart/mixed; boundary="MIX"',
        "",
        "--MIX",
        'Content-Type: multipart/related; boundary="REL"',
        "",
        "--REL",
        "Content-Type: text/html; charset=utf-8",
        "",
        '<p>Hi <img src="cid:logo"></p>',
        "--REL",
        'Content-Type: image/png; name="logo.png"',
        "Content-ID: <logo>",
        "Content-Transfer-Encoding: base64",
        'Content-Disposition: inline; filename="logo.png"',
        "",
        "iVBORw0KGgo=",
        "--REL--",
        "--MIX",
        'Content-Type: application/pdf; name="Resume.pdf"',
        "Content-Transfer-Encoding: base64",
        'Content-Disposition: attachment; filename="Resume.pdf"',
        "",
        "JVBERi0xLjQK",
        "--MIX--",
        "",
      ].join("\r\n"),
    );

    await storeInboundNotification(notification());

    const uploads = s3Send.mock.calls
      .map((call) => call[0] as { input: { Key?: string; Bucket?: string } })
      .filter((command) => command.input.Key?.startsWith("inbound-attachments/"));
    expect(uploads).toHaveLength(1);
    expect(uploads[0]?.input).toMatchObject({
      Bucket: "usesend-inbound-test",
      Key: "inbound-attachments/msg-1/0-Resume.pdf",
    });

    expect(db.inboundEmail.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        attachments: {
          create: [
            expect.objectContaining({
              filename: "Resume.pdf",
              contentType: "application/pdf",
              s3Key: "inbound-attachments/msg-1/0-Resume.pdf",
            }),
          ],
        },
      }),
      include: expect.anything(),
    });
    expect(WebhookService.emit).toHaveBeenCalledWith(
      7,
      "email.received",
      expect.objectContaining({
        id: 44,
        attachments: [
          { id: 9, filename: "Resume.pdf", contentType: "application/pdf", size: 9 },
        ],
      }),
      { domainId: 3 },
    );
  });
});
