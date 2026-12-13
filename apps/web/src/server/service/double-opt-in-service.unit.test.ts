import { createHash, createHmac } from "crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  confirmDoubleOptInSubscription,
  getDoubleOptInFallbackFrom,
  sendDoubleOptInConfirmationEmail,
} from "~/server/service/double-opt-in-service";

const {
  mockDb,
  mockSendEmail,
  mockRendererRender,
  mockLogger,
  mockValidateDomainFromEmail,
} = vi.hoisted(() => ({
  mockDb: {
    contact: {
      findUnique: vi.fn(),
      updateManyAndReturn: vi.fn(),
    },
    domain: {
      findFirst: vi.fn(),
    },
  },
  mockSendEmail: vi.fn(),
  mockRendererRender: vi.fn(),
  mockLogger: {
    error: vi.fn(),
  },
  mockValidateDomainFromEmail: vi.fn(),
}));

vi.mock("~/server/db", () => ({
  db: mockDb,
}));

vi.mock("~/server/service/email-service", () => ({
  sendEmail: mockSendEmail,
}));

vi.mock("~/server/logger/log", () => ({
  logger: mockLogger,
}));

vi.mock("~/server/service/domain-service", () => ({
  validateDomainFromEmail: mockValidateDomainFromEmail,
}));

vi.mock("@usesend/email-editor/src/renderer", () => ({
  EmailRenderer: vi.fn().mockImplementation(() => ({
    render: mockRendererRender,
  })),
}));

function getHash(contactId: string, expiresAt: number) {
  const signature = createHmac("sha256", process.env.NEXTAUTH_SECRET ?? "")
    .update(
      JSON.stringify([
        "double-opt-in",
        contactId,
        expiresAt,
        "alice@example.com",
      ]),
    )
    .digest("hex");
  return `v2.${signature}`;
}

function getLegacyHash(contactId: string, expiresAt: number) {
  const secret = process.env.NEXTAUTH_SECRET ?? "";
  return createHash("sha256")
    .update(`${contactId}-${expiresAt}-${secret}`)
    .digest("hex");
}

describe("double-opt-in-service", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-02-08T00:00:00.000Z"));

    mockDb.contact.findUnique.mockReset();
    mockDb.contact.updateManyAndReturn.mockReset();
    mockDb.domain.findFirst.mockReset();
    mockSendEmail.mockReset();
    mockRendererRender.mockReset();
    mockLogger.error.mockReset();
    mockValidateDomainFromEmail.mockReset();
    mockValidateDomainFromEmail.mockResolvedValue({
      id: 1,
      name: "example.com",
      status: "SUCCESS",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("skips sending when double opt-in is disabled", async () => {
    mockDb.contact.findUnique.mockResolvedValue({
      id: "contact_1",
      email: "alice@example.com",
      firstName: "Alice",
      lastName: "Smith",
      contactBookId: "book_1",
      contactBook: {
        id: "book_1",
        name: "Newsletter",
        doubleOptInEnabled: false,
        doubleOptInFrom: null,
        doubleOptInSubject: null,
        doubleOptInContent: null,
      },
    });

    await sendDoubleOptInConfirmationEmail({
      contactId: "contact_1",
      contactBookId: "book_1",
      teamId: 7,
    });

    expect(mockDb.domain.findFirst).not.toHaveBeenCalled();
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it("uses the team's oldest verified domain as the fallback sender", async () => {
    mockDb.domain.findFirst.mockResolvedValue({ name: "example.com" });

    await expect(getDoubleOptInFallbackFrom(7)).resolves.toBe(
      "hello@example.com",
    );
    expect(mockDb.domain.findFirst).toHaveBeenCalledWith({
      where: { teamId: 7, status: "SUCCESS" },
      select: { name: true },
      orderBy: { createdAt: "asc" },
    });
  });

  it("has no fallback sender without a verified domain", async () => {
    mockDb.domain.findFirst.mockResolvedValue(null);

    await expect(getDoubleOptInFallbackFrom(7)).resolves.toBeNull();
  });

  it("throws when no verified domain exists", async () => {
    mockDb.contact.findUnique.mockResolvedValue({
      id: "contact_1",
      email: "alice@example.com",
      firstName: "Alice",
      lastName: "Smith",
      contactBookId: "book_1",
      contactBook: {
        id: "book_1",
        name: "Newsletter",
        doubleOptInEnabled: true,
        doubleOptInFrom: null,
        doubleOptInSubject: "Confirm {{firstName}}",
        doubleOptInContent: JSON.stringify({ type: "doc", content: [] }),
      },
    });
    mockDb.domain.findFirst.mockResolvedValue(null);

    await expect(
      sendDoubleOptInConfirmationEmail({
        contactId: "contact_1",
        contactBookId: "book_1",
        teamId: 7,
      }),
    ).rejects.toThrow(
      "Double opt-in requires at least one verified domain to send confirmation emails",
    );
    expect(mockSendEmail).not.toHaveBeenCalled();
  });

  it("sends rendered confirmation email with template variables", async () => {
    mockDb.contact.findUnique.mockResolvedValue({
      id: "contact_1",
      email: "alice@example.com",
      firstName: "Alice",
      lastName: "Smith",
      contactBookId: "book_1",
      contactBook: {
        id: "book_1",
        name: "Newsletter",
        doubleOptInEnabled: true,
        doubleOptInFrom: null,
        doubleOptInSubject: "Confirm {{firstName}}",
        doubleOptInContent: JSON.stringify({ type: "doc", content: [] }),
      },
    });
    mockDb.domain.findFirst.mockResolvedValue({ name: "example.com" });
    mockRendererRender.mockResolvedValue(
      '<p>Click <a href="{{doubleOptInUrl}}">confirm</a></p>',
    );

    await sendDoubleOptInConfirmationEmail({
      contactId: "contact_1",
      contactBookId: "book_1",
      teamId: 7,
    });

    const sendArgs = mockSendEmail.mock.calls[0]?.[0];
    expect(sendArgs.from).toBe("hello@example.com");
    expect(sendArgs.subject).toBe("Confirm Alice");
    expect(sendArgs.html).toContain("contactId=contact_1");
    expect(sendArgs.html).not.toContain("{{doubleOptInUrl}}");
    expect(sendArgs.html).toContain(
      getHash("contact_1", Date.now() + 7 * 86400000),
    );
    expect(sendArgs.teamId).toBe(7);
  });

  it("falls back to plain HTML when template rendering fails", async () => {
    mockDb.contact.findUnique.mockResolvedValue({
      id: "contact_1",
      email: "alice@example.com",
      firstName: "Alice",
      lastName: "Smith",
      contactBookId: "book_1",
      contactBook: {
        id: "book_1",
        name: "Newsletter",
        doubleOptInEnabled: true,
        doubleOptInFrom: null,
        doubleOptInSubject: "Confirm {{firstName}}",
        doubleOptInContent: JSON.stringify({ type: "doc", content: [] }),
      },
    });
    mockDb.domain.findFirst.mockResolvedValue({ name: "example.com" });
    mockRendererRender.mockRejectedValue(new Error("render failed"));

    await sendDoubleOptInConfirmationEmail({
      contactId: "contact_1",
      contactBookId: "book_1",
      teamId: 7,
    });

    const sendArgs = mockSendEmail.mock.calls[0]?.[0];
    expect(sendArgs.html).toContain("Please confirm your subscription");
    expect(sendArgs.html).toContain("contactId=contact_1");
    expect(mockLogger.error).toHaveBeenCalled();
  });

  it("replaces empty template variables instead of leaving tokens", async () => {
    mockDb.contact.findUnique.mockResolvedValue({
      id: "contact_1",
      email: "alice@example.com",
      firstName: null,
      lastName: null,
      contactBookId: "book_1",
      contactBook: {
        id: "book_1",
        name: "Newsletter",
        doubleOptInEnabled: true,
        doubleOptInFrom: null,
        doubleOptInSubject: "Confirm {{firstName}}",
        doubleOptInContent: JSON.stringify({ type: "doc", content: [] }),
      },
    });
    mockDb.domain.findFirst.mockResolvedValue({ name: "example.com" });
    mockRendererRender.mockResolvedValue("<p>Test</p>");

    await sendDoubleOptInConfirmationEmail({
      contactId: "contact_1",
      contactBookId: "book_1",
      teamId: 7,
    });

    const sendArgs = mockSendEmail.mock.calls[0]?.[0];
    expect(sendArgs.subject).toBe("Confirm ");
  });

  it("uses configured double opt-in from address when present", async () => {
    mockDb.contact.findUnique.mockResolvedValue({
      id: "contact_1",
      email: "alice@example.com",
      firstName: "Alice",
      lastName: "Smith",
      contactBookId: "book_1",
      contactBook: {
        id: "book_1",
        name: "Newsletter",
        doubleOptInEnabled: true,
        doubleOptInFrom: "Newsletter <hello@example.com>",
        doubleOptInSubject: "Confirm {{firstName}}",
        doubleOptInContent: JSON.stringify({ type: "doc", content: [] }),
      },
    });
    mockRendererRender.mockResolvedValue("<p>Test</p>");

    await sendDoubleOptInConfirmationEmail({
      contactId: "contact_1",
      contactBookId: "book_1",
      teamId: 7,
    });

    expect(mockDb.domain.findFirst).not.toHaveBeenCalled();
    expect(mockValidateDomainFromEmail).toHaveBeenCalledWith(
      "Newsletter <hello@example.com>",
      7,
    );
    const sendArgs = mockSendEmail.mock.calls[0]?.[0];
    expect(sendArgs.from).toBe("Newsletter <hello@example.com>");
  });

  it("rejects invalid confirmation links", async () => {
    await expect(
      confirmDoubleOptInSubscription({
        contactId: "contact_1",
        expiresAt: "not-a-number",
        hash: "abc",
      }),
    ).rejects.toThrow("Invalid confirmation link");
  });

  it("rejects expired confirmation links", async () => {
    await expect(
      confirmDoubleOptInSubscription({
        contactId: "contact_1",
        expiresAt: String(Date.now() - 1),
        hash: "abc",
      }),
    ).rejects.toThrow("Confirmation link has expired");
  });

  it("rejects links with invalid signatures", async () => {
    await expect(
      confirmDoubleOptInSubscription({
        contactId: "contact_1",
        expiresAt: String(Date.now() + 60_000),
        hash: "invalid-hash",
      }),
    ).rejects.toThrow("Invalid confirmation link");
    expect(mockDb.contact.updateManyAndReturn).not.toHaveBeenCalled();
  });

  it("returns existing contact when already subscribed", async () => {
    const expiresAt = Date.now() + 60_000;
    const contact = {
      id: "contact_1",
      email: "alice@example.com",
      subscribed: true,
    };

    mockDb.contact.findUnique.mockResolvedValue(contact);

    const result = await confirmDoubleOptInSubscription({
      contactId: "contact_1",
      expiresAt: String(expiresAt),
      hash: getHash("contact_1", expiresAt),
    });

    expect(result).toBe(contact);
    expect(mockDb.contact.updateManyAndReturn).not.toHaveBeenCalled();
  });

  it("rejects confirmation for contacts with explicit unsubscribe reasons", async () => {
    const expiresAt = Date.now() + 60_000;
    const contact = {
      id: "contact_1",
      email: "alice@example.com",
      subscribed: false,
      unsubscribeReason: "UNSUBSCRIBED",
    };

    mockDb.contact.findUnique.mockResolvedValue(contact);

    await expect(
      confirmDoubleOptInSubscription({
        contactId: "contact_1",
        expiresAt: String(expiresAt),
        hash: getHash("contact_1", expiresAt),
      }),
    ).rejects.toThrow("Invalid confirmation link");
    expect(mockDb.contact.updateManyAndReturn).not.toHaveBeenCalled();
  });

  it("activates pending contacts with a valid link", async () => {
    const expiresAt = Date.now() + 60_000;

    mockDb.contact.findUnique.mockResolvedValue({
      id: "contact_1",
      email: "alice@example.com",
      subscribed: false,
    });
    mockDb.contact.updateManyAndReturn.mockResolvedValue([
      {
        id: "contact_1",
        email: "alice@example.com",
        subscribed: true,
        unsubscribeReason: null,
      },
    ]);

    const result = await confirmDoubleOptInSubscription({
      contactId: "contact_1",
      expiresAt: String(expiresAt),
      hash: getHash("contact_1", expiresAt),
    });

    expect(mockDb.contact.updateManyAndReturn).toHaveBeenCalledWith({
      where: {
        id: "contact_1",
        email: "alice@example.com",
        subscribed: false,
        unsubscribeReason: null,
      },
      data: {
        subscribed: true,
        doubleOptInConfirmedAt: new Date("2026-02-08T00:00:00.000Z"),
      },
    });
    expect(result).toMatchObject({
      id: "contact_1",
      email: "alice@example.com",
      subscribed: true,
    });
  });

  it("rejects a link sent to a previous email address", async () => {
    const expiresAt = Date.now() + 60_000;
    mockDb.contact.findUnique.mockResolvedValue({
      email: "bob@example.com",
      subscribed: false,
    });
    await expect(
      confirmDoubleOptInSubscription({
        contactId: "contact_1",
        expiresAt: String(expiresAt),
        hash: getHash("contact_1", expiresAt),
      }),
    ).rejects.toThrow("Invalid confirmation link");
    expect(mockDb.contact.updateManyAndReturn).not.toHaveBeenCalled();
  });

  it("honors legacy links for contacts unchanged since sending", async () => {
    const expiresAt = Date.now() + 7 * 86400000;
    const pending = {
      id: "contact_1",
      email: "alice@example.com",
      subscribed: false,
      updatedAt: new Date(),
    };
    mockDb.contact.findUnique.mockResolvedValue(pending);
    mockDb.contact.updateManyAndReturn.mockResolvedValue([
      { ...pending, subscribed: true },
    ]);
    const link = {
      contactId: "contact_1",
      expiresAt: String(expiresAt),
      hash: getLegacyHash("contact_1", expiresAt),
    };

    await expect(confirmDoubleOptInSubscription(link)).resolves.toMatchObject({
      subscribed: true,
    });
    mockDb.contact.findUnique.mockResolvedValue({
      ...pending,
      updatedAt: new Date(Date.now() + 1000),
    });
    await expect(confirmDoubleOptInSubscription(link)).rejects.toThrow(
      "Invalid confirmation link",
    );
    expect(mockDb.contact.updateManyAndReturn).toHaveBeenCalledTimes(1);
  });

  it("returns the first confirmation when two clicks read the same pending contact", async () => {
    const expiresAt = Date.now() + 60_000;
    const pending = {
      id: "contact_1",
      email: "alice@example.com",
      subscribed: false,
      unsubscribeReason: null,
    };
    const confirmed = {
      ...pending,
      subscribed: true,
      doubleOptInConfirmedAt: new Date(),
    };
    mockDb.contact.findUnique
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(pending)
      .mockResolvedValue(confirmed);
    mockDb.contact.updateManyAndReturn
      .mockResolvedValueOnce([confirmed])
      .mockResolvedValueOnce([]);
    const link = {
      contactId: "contact_1",
      expiresAt: String(expiresAt),
      hash: getHash("contact_1", expiresAt),
    };

    const results = await Promise.all([
      confirmDoubleOptInSubscription(link),
      confirmDoubleOptInSubscription(link),
    ]);

    expect(results).toEqual([confirmed, confirmed]);
    expect(mockDb.contact.updateManyAndReturn).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: pending }),
    );
  });

  it.each([
    {
      action: "unsubscribe",
      subscribed: false,
      unsubscribeReason: "UNSUBSCRIBED",
      doubleOptInConfirmedAt: null,
    },
    {
      action: "unsubscribe after a confirmation",
      subscribed: false,
      unsubscribeReason: "UNSUBSCRIBED",
      doubleOptInConfirmedAt: new Date("2026-02-08T00:00:00.000Z"),
    },
  ])("rejects a concurrent $action", async ({ action, ...state }) => {
    const expiresAt = Date.now() + 60_000;
    const pending = {
      id: "contact_1",
      email: "alice@example.com",
      subscribed: false,
      unsubscribeReason: null,
      doubleOptInConfirmedAt: null,
    };
    mockDb.contact.findUnique
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce({ ...pending, ...state });
    mockDb.contact.updateManyAndReturn.mockResolvedValueOnce([]);

    await expect(
      confirmDoubleOptInSubscription({
        contactId: pending.id,
        expiresAt: String(expiresAt),
        hash: getHash(pending.id, expiresAt),
      }),
    ).rejects.toThrow("Invalid confirmation link");
    expect(mockDb.contact.updateManyAndReturn).toHaveBeenCalledTimes(1);
  });

  it("accepts a concurrent API subscription without recording confirmation", async () => {
    const expiresAt = Date.now() + 60_000;
    const pending = {
      id: "contact_1",
      email: "alice@example.com",
      subscribed: false,
      unsubscribeReason: null,
      doubleOptInConfirmedAt: null,
    };
    const subscribed = { ...pending, subscribed: true };
    mockDb.contact.findUnique
      .mockResolvedValueOnce(pending)
      .mockResolvedValueOnce(subscribed);
    mockDb.contact.updateManyAndReturn.mockResolvedValueOnce([]);

    const result = await confirmDoubleOptInSubscription({
      contactId: pending.id,
      expiresAt: String(expiresAt),
      hash: getHash(pending.id, expiresAt),
    });

    expect(result).toBe(subscribed);
    expect(result.doubleOptInConfirmedAt).toBeNull();
    expect(mockDb.contact.updateManyAndReturn).toHaveBeenCalledTimes(1);
  });

  it("records the time the link was clicked, not when it was sent", async () => {
    const expiresAt = Date.now() + 60_000;
    vi.setSystemTime(new Date("2026-02-08T00:00:30.000Z"));

    mockDb.contact.findUnique.mockResolvedValue({
      id: "contact_1",
      email: "alice@example.com",
      subscribed: false,
      unsubscribeReason: null,
      doubleOptInConfirmedAt: null,
    });
    mockDb.contact.updateManyAndReturn.mockImplementation(({ data }) => [
      {
        id: "contact_1",
        ...data,
      },
    ]);

    const result = await confirmDoubleOptInSubscription({
      contactId: "contact_1",
      expiresAt: String(expiresAt),
      hash: getHash("contact_1", expiresAt),
    });

    expect(result.doubleOptInConfirmedAt).toEqual(
      new Date("2026-02-08T00:00:30.000Z"),
    );
  });

  it("keeps the original confirmation time when the link is clicked again", async () => {
    const expiresAt = Date.now() + 60_000;
    const confirmedAt = new Date("2026-02-01T12:00:00.000Z");
    const contact = {
      id: "contact_1",
      email: "alice@example.com",
      subscribed: true,
      unsubscribeReason: null,
      doubleOptInConfirmedAt: confirmedAt,
    };

    mockDb.contact.findUnique.mockResolvedValue(contact);

    const result = await confirmDoubleOptInSubscription({
      contactId: "contact_1",
      expiresAt: String(expiresAt),
      hash: getHash("contact_1", expiresAt),
    });

    expect(mockDb.contact.updateManyAndReturn).not.toHaveBeenCalled();
    expect(result.doubleOptInConfirmedAt).toBe(confirmedAt);
  });
});
