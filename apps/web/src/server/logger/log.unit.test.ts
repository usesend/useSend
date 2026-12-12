import pino from "pino";
import { expect, it } from "vitest";
import { loggerOptions } from "~/server/logger/log";

it("redacts message fields and child bindings while preserving operational IDs", () => {
  const lines: string[] = [];
  const logger = pino(
    { ...loggerOptions, level: "info" },
    {
      write: (line) => lines.push(line),
    },
  );
  const child = logger.child({
    teamId: 7,
    contactEmail: "private@example.com",
  });
  child.info({
    campaignId: "campaign_1",
    to: ["private@example.com"],
    originalBcc: ["private@example.com"],
    recipients: ["private@example.com"],
    suppressedEmails: [{ to: "private@example.com" }],
    payload: {
      email: "private@example.com",
      html: "private body",
      attachments: ["private file"],
    },
    req: { headers: { authorization: "Bearer private" } },
    apiKey: "private key",
  });

  expect(lines).toHaveLength(1);
  expect(lines[0]).not.toContain("private");
  expect(JSON.parse(lines[0]!)).toMatchObject({
    teamId: 7,
    campaignId: "campaign_1",
  });
});
