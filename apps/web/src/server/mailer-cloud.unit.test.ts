import { sendSignUpEmail, sendTeamInviteEmail } from "~/server/mailer";
import { emailSchema } from "~/server/public-api/schemas/email-schema";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getTeamAndApiKey, incr, error, sendEmail, update } = vi.hoisted(() => ({
  getTeamAndApiKey: vi.fn(),
  incr: vi.fn(),
  error: vi.fn(),
  sendEmail: vi.fn(),
  update: vi.fn(),
}));

vi.mock("~/env", () => ({
  env: {
    NODE_ENV: "production",
    FROM_EMAIL: "hello@example.com",
    UNSEND_API_KEY: "us_test",
  },
}));
vi.mock("~/utils/common", () => ({ isSelfHosted: () => false }));
vi.mock("~/server/db", () => ({ db: { apiKey: { update } } }));
vi.mock("~/server/service/domain-service", () => ({ getDomains: vi.fn() }));
vi.mock("~/server/service/email-service", () => ({ sendEmail }));
vi.mock("~/server/logger/log", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error },
}));
vi.mock("~/server/email-templates", () => ({
  renderOtpEmail: vi.fn(async () => "<p>otp</p>"),
  renderTeamInviteEmail: vi.fn(async () => "<p>invite</p>"),
}));

vi.mock("~/server/service/api-service", () => ({ getTeamAndApiKey }));
vi.mock("~/server/redis", () => ({
  redisKey: (key: string) => key,
  getRedis: () => ({ incr, ttl: vi.fn().mockResolvedValue(1) }),
}));

describe("system emails on cloud", () => {
  const url = "https://app.example.com/callback?token=secret";

  beforeEach(() => {
    vi.clearAllMocks();
    update.mockResolvedValue({});
    getTeamAndApiKey.mockResolvedValue({
      team: { id: 42, apiRateLimit: 2 },
      apiKey: { id: 17, domainId: 3 },
    });
    incr.mockResolvedValue(2);
  });

  it("sends sign-in codes under the configured key without storing the body", async () => {
    await sendSignUpEmail("user@example.com", "abc123", url);

    expect(getTeamAndApiKey).toHaveBeenCalledWith("us_test");
    expect(incr).toHaveBeenCalledWith("rl:42");
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        teamId: 42,
        apiKeyId: 17,
        to: "user@example.com",
        from: "hello@example.com",
        html: "<p>otp</p>",
        text: expect.stringContaining("abc123"),
        storeBody: false,
      }),
    );
  });

  it("keeps invite links out of the email log", async () => {
    await sendTeamInviteEmail("new@example.com", url, "Acme");
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        teamId: 42,
        apiKeyId: 17,
        html: "<p>invite</p>",
        text: expect.stringContaining(url),
        storeBody: false,
      }),
    );
  });

  it.each(["FORBIDDEN", "RATE_LIMITED"])(
    "logs %s without sending",
    async (code) => {
      if (code === "FORBIDDEN") getTeamAndApiKey.mockResolvedValueOnce(null);
      else incr.mockResolvedValueOnce(3);
      await sendSignUpEmail("user@example.com", "abc123", url);
      expect(sendEmail).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({ code }),
        "Error sending email using usesend",
      );
    },
  );

  it("strips storeBody from public send requests", () => {
    expect(
      emailSchema.parse({
        to: "user@example.com",
        from: "hello@example.com",
        subject: "Hello",
        text: "Hello",
        storeBody: false,
      }),
    ).not.toHaveProperty("storeBody");
  });
});
