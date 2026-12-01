import { describe, expect, it, vi } from "vitest";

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

import { db } from "~/server/db";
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
});
