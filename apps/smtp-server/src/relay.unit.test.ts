import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendEmailToUseSend } from "./relay";

const payload = {
  from: "sender@example.com",
  to: '"Doe, Jane" <jane@example.com>',
  cc: "copy@example.com",
  bcc: "hidden@example.com",
  subject: "OTP 987654",
  text: "Private body",
  html: "<p>Private body</p>",
  attachments: [{ filename: "invoice.pdf", content: "JVBERi0xLjQK" }],
};

describe("sendEmailToUseSend", () => {
  const send = () =>
    sendEmailToUseSend(payload, "test-key", "https://app.example.com", 3);

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("forwards the full message but logs only status and counts", async () => {
    vi.mocked(fetch).mockResolvedValue(
      Response.json({ emailId: "id", ...payload }),
    );
    await send();

    expect(fetch).toHaveBeenCalledWith(
      new URL("https://app.example.com/api/v1/emails"),
      {
        method: "POST",
        headers: {
          Authorization: "Bearer test-key",
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      },
    );
    expect(vi.mocked(console.log).mock.calls).toEqual([
      [
        "Email sent successfully",
        { status: 200, envelopeRecipientCount: 3, attachmentCount: 1 },
      ],
    ]);
    expect(console.error).not.toHaveBeenCalled();
  });

  it("omits the payload and API response from logs and SMTP errors", async () => {
    vi.mocked(fetch).mockResolvedValue(
      new Response("Invalid sender@example.com", { status: 400 }),
    );
    await expect(send()).rejects.toThrow(
      /^Failed to send email: useSend API returned 400$/,
    );
    expect(vi.mocked(console.error).mock.calls).toEqual([
      [
        "useSend API rejected email",
        { status: 400, envelopeRecipientCount: 3, attachmentCount: 1 },
      ],
    ]);
    expect(console.log).not.toHaveBeenCalled();
  });

  it("does not propagate credentials echoed by fetch", async () => {
    vi.mocked(fetch).mockRejectedValue(
      new Error("Invalid header: Bearer test-key"),
    );
    await expect(send()).rejects.toThrow(
      /^Failed to send email: useSend API request failed$/,
    );
    expect(vi.mocked(console.error).mock.calls).toEqual([
      [
        "useSend API request failed",
        { envelopeRecipientCount: 3, attachmentCount: 1 },
      ],
    ]);
    expect(console.log).not.toHaveBeenCalled();
  });
});
