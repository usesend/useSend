import { Writable } from "node:stream";
import pino from "pino";
import { describe, expect, it } from "vitest";
import { createLoggerOptions } from "~/server/logger/log";

function createTestLogger() {
  const lines: Record<string, unknown>[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      const text = chunk.toString().trim();
      if (text) {
        lines.push(JSON.parse(text) as Record<string, unknown>);
      }
      callback();
    },
  });

  const testLogger = pino(createLoggerOptions({ level: "debug" }), stream);
  return { testLogger, lines };
}

describe("createLoggerOptions PII redaction", () => {
  it("redacts sensitive email, recipient, and credential fields while preserving operational IDs", () => {
    const { testLogger, lines } = createTestLogger();

    testLogger.info(
      {
        teamId: 42,
        campaignId: "cmp_123",
        email: "alice@example.com",
        contactEmail: "bob@example.com",
        to: ["to-user@example.com"],
        cc: ["direct-cc@example.com"],
        bcc: ["direct-bcc@example.com"],
        recipients: ["bounced@example.com"],
        originalCc: ["cc@example.com"],
        filteredCc: [],
        originalBcc: ["ceo@example.com"],
        filteredBcc: ["cfo@example.com"],
        suppressedEmails: [
          {
            to: ["suppressed@example.com"],
            suppressedAddresses: ["suppressed@example.com"],
          },
        ],
        apiKey: "us_secret_key",
        authorization: "Bearer secret_token",
      },
      "Campaign send event",
    );

    expect(lines).toHaveLength(1);
    const entry = lines[0]!;
    expect(entry.teamId).toBe(42);
    expect(entry.campaignId).toBe("cmp_123");
    expect(entry.email).toBe("[REDACTED]");
    expect(entry.contactEmail).toBe("[REDACTED]");
    expect(entry.to).toBe("[REDACTED]");
    expect(entry.cc).toBe("[REDACTED]");
    expect(entry.bcc).toBe("[REDACTED]");
    expect(entry.recipients).toBe("[REDACTED]");
    expect(entry.originalCc).toBe("[REDACTED]");
    expect(entry.filteredCc).toBe("[REDACTED]");
    expect(entry.originalBcc).toBe("[REDACTED]");
    expect(entry.filteredBcc).toBe("[REDACTED]");
    expect(entry.suppressedEmails).toBe("[REDACTED]");
    expect(entry.apiKey).toBe("[REDACTED]");
    expect(entry.authorization).toBe("[REDACTED]");

    const serialized = JSON.stringify(entry);
    expect(serialized).not.toContain("alice@example.com");
    expect(serialized).not.toContain("bob@example.com");
    expect(serialized).not.toContain("to-user@example.com");
    expect(serialized).not.toContain("direct-cc@example.com");
    expect(serialized).not.toContain("direct-bcc@example.com");
    expect(serialized).not.toContain("bounced@example.com");
    expect(serialized).not.toContain("ceo@example.com");
    expect(serialized).not.toContain("suppressed@example.com");
    expect(serialized).not.toContain("us_secret_key");
    expect(serialized).not.toContain("secret_token");
  });

  it("redacts nested PII fields and child logger bindings", () => {
    const { testLogger, lines } = createTestLogger();
    const child = testLogger.child({
      teamId: 7,
      contactEmail: "nested-child@example.com",
    });

    child.warn(
      {
        payload: {
          email: "nested@example.com",
          to: ["nested-to@example.com"],
          recipients: ["nested-rcpt@example.com"],
        },
        req: { headers: { authorization: "Bearer req_secret" } },
        region: "us-east-1",
      },
      "Suppression check warning",
    );

    expect(lines).toHaveLength(1);
    const entry = lines[0]!;
    expect(entry.teamId).toBe(7);
    expect(entry.region).toBe("us-east-1");
    expect(entry.contactEmail).toBe("[REDACTED]");
    const payload = entry.payload as Record<string, unknown>;
    expect(payload.email).toBe("[REDACTED]");
    expect(payload.to).toBe("[REDACTED]");
    expect(payload.recipients).toBe("[REDACTED]");
    expect(
      (
        (entry.req as Record<string, unknown>).headers as Record<
          string,
          unknown
        >
      ).authorization,
    ).toBe("[REDACTED]");

    const serialized = JSON.stringify(entry);
    expect(serialized).not.toContain("nested-child@example.com");
    expect(serialized).not.toContain("nested@example.com");
    expect(serialized).not.toContain("nested-to@example.com");
    expect(serialized).not.toContain("nested-rcpt@example.com");
    expect(serialized).not.toContain("req_secret");
  });
});
