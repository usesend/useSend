import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockSendEmail, mockGetDomains, mockFindFirstTeam } = vi.hoisted(() => ({
  mockSendEmail: vi.fn(),
  mockGetDomains: vi.fn(),
  mockFindFirstTeam: vi.fn(),
}));

vi.mock("~/env", () => ({
  env: { NODE_ENV: "production", FROM_EMAIL: "hello@example.com" },
}));
vi.mock("~/utils/common", () => ({ isSelfHosted: () => true }));
vi.mock("~/server/db", () => ({
  db: { team: { findFirst: mockFindFirstTeam } },
}));
vi.mock("~/server/service/domain-service", () => ({
  getDomains: mockGetDomains,
}));
vi.mock("~/server/service/email-service", () => ({
  sendEmail: mockSendEmail,
}));
vi.mock("~/server/logger/log", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("~/server/email-templates", () => ({
  renderOtpEmail: vi.fn(async () => "<p>otp</p>"),
  renderTeamInviteEmail: vi.fn(async () => "<p>invite</p>"),
}));

import { sendSignUpEmail, sendTeamInviteEmail } from "~/server/mailer";

describe("system emails on self-hosted", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindFirstTeam.mockResolvedValue({ id: 1 });
    mockGetDomains.mockResolvedValue([{ name: "example.com" }]);
  });

  it("sends the sign-in email without storing its body on the team", async () => {
    await sendSignUpEmail(
      "admin@example.com",
      "abc123",
      "https://app.example.com/api/auth/callback/email?token=abc123",
    );

    expect(mockSendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        teamId: 1,
        to: "admin@example.com",
        from: "hello@example.com",
        html: "<p>otp</p>",
        text: expect.stringContaining("abc123"),
        storeBody: false,
      }),
    );
  });

  it("sends team invites without storing their body on the team", async () => {
    await sendTeamInviteEmail(
      "new@example.com",
      "https://app.example.com/join-team?inviteId=inv_1",
      "Acme",
    );

    expect(mockSendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ storeBody: false }),
    );
  });
});
