import { afterEach, describe, expect, it, vi } from "vitest";
import { sendEmailToUseSend, summarizeEmailForLog } from "./relay";

describe("summarizeEmailForLog", () => {
  it("counts recipients and attachments without exposing addresses or content", () => {
    const summary = summarizeEmailForLog({
      from: "sender@example.com",
      to: '"Doe, Jane" <jane@example.com>, alice@example.com',
      cc: "copy@example.com",
      bcc: ["hidden1@example.com", "hidden2@example.com"],
      subject: "Your OTP is 987654",
      text: "Secret body",
      html: "<p>Secret html</p>",
      attachments: [
        { filename: "invoice.pdf", content: "JVBERi0xLjQK" },
      ],
    });

    expect(summary).toEqual({
      recipientCount: 5,
      toCount: 2,
      ccCount: 1,
      bccCount: 2,
      attachmentCount: 1,
    });
    expect(JSON.stringify(summary)).not.toContain("@example.com");
    expect(JSON.stringify(summary)).not.toContain("987654");
    expect(JSON.stringify(summary)).not.toContain("JVBERi0xLjQK");
  });
});

describe("sendEmailToUseSend", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("omits raw email bodies, attachments, and recipient addresses from error logs", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const mockFetch = vi.fn().mockResolvedValue(
      new Response("rate limit exceeded", { status: 429 }),
    ) as unknown as typeof fetch;

    await expect(
      sendEmailToUseSend(
        {
          from: "noreply@acme.test",
          to: "victim@acme.test",
          cc: "cc-user@acme.test",
          bcc: "secret-bcc@acme.test",
          subject: "Password reset code 445566",
          text: "Reset token: super-secret-token-xyz",
          html: "<p>Reset token: super-secret-token-xyz</p>",
          attachments: [
            { filename: "statement.pdf", content: "BASE64_SECRET_PAYLOAD" },
          ],
        },
        "us_test_api_key",
        "https://app.usesend.com",
        mockFetch,
      ),
    ).rejects.toThrow("Failed to send email: rate limit exceeded");

    expect(errorSpy).toHaveBeenCalledWith("useSend API error response:", {
      status: 429,
      error: "rate limit exceeded",
      recipientCount: 3,
      toCount: 1,
      ccCount: 1,
      bccCount: 1,
      attachmentCount: 1,
    });

    const allOutput = JSON.stringify([
      ...errorSpy.mock.calls,
      ...logSpy.mock.calls,
    ]);
    expect(allOutput).not.toContain("victim@acme.test");
    expect(allOutput).not.toContain("cc-user@acme.test");
    expect(allOutput).not.toContain("secret-bcc@acme.test");
    expect(allOutput).not.toContain("noreply@acme.test");
    expect(allOutput).not.toContain("445566");
    expect(allOutput).not.toContain("super-secret-token-xyz");
    expect(allOutput).not.toContain("BASE64_SECRET_PAYLOAD");
    expect(allOutput).not.toContain("us_test_api_key");
  });

  it("relays the full payload to the API on success without logging recipient addresses", async () => {
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ emailId: "em_123" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    ) as unknown as typeof fetch;

    const payload = {
      from: "noreply@acme.test",
      to: "alice@acme.test",
      bcc: "hidden@acme.test",
      subject: "Hello",
      text: "Private body",
    };

    const result = await sendEmailToUseSend(
      payload,
      "us_test_api_key",
      "https://app.usesend.com",
      mockFetch,
    );

    expect(result).toEqual({ emailId: "em_123" });
    expect(mockFetch).toHaveBeenCalledWith(
      "https://app.usesend.com/api/v1/emails",
      expect.objectContaining({
        method: "POST",
        headers: {
          Authorization: "Bearer us_test_api_key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      }),
    );

    const allLogs = JSON.stringify(logSpy.mock.calls);
    expect(allLogs).not.toContain("alice@acme.test");
    expect(allLogs).not.toContain("hidden@acme.test");
    expect(allLogs).not.toContain("Private body");
  });
});
