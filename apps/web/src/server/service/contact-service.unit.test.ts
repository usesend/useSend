import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  addOrUpdateContact,
  resendDoubleOptInConfirmationInContactBook,
  updateContactInContactBook,
  updateContactSubscription,
} from "~/server/service/contact-service";

const {
  mockDb,
  mockWebhookEmit,
  mockSendDoubleOptInConfirmationEmail,
  mockAddBulkContactJobs,
  mockLogger,
} = vi.hoisted(() => ({
  mockDb: {
    contactBook: {
      findUnique: vi.fn(),
    },
    contact: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      upsert: vi.fn(),
    },
  },
  mockWebhookEmit: vi.fn(),
  mockSendDoubleOptInConfirmationEmail: vi.fn(),
  mockAddBulkContactJobs: vi.fn(),
  mockLogger: {
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("~/server/db", () => ({
  db: mockDb,
}));

vi.mock("~/server/service/webhook-service", () => ({
  WebhookService: {
    emit: mockWebhookEmit,
  },
}));

vi.mock("~/server/service/double-opt-in-service", () => ({
  sendDoubleOptInConfirmationEmail: mockSendDoubleOptInConfirmationEmail,
}));

vi.mock("~/server/service/contact-queue-service", () => ({
  ContactQueueService: {
    addBulkContactJobs: mockAddBulkContactJobs,
  },
}));

vi.mock("~/server/logger/log", () => ({
  logger: mockLogger,
}));

const createdAt = new Date("2026-02-08T00:00:00.000Z");

describe("contact-service addOrUpdateContact", () => {
  beforeEach(() => {
    mockDb.contactBook.findUnique.mockReset();
    mockDb.contact.findFirst.mockReset();
    mockDb.contact.findUnique.mockReset();
    mockDb.contact.update.mockReset();
    mockDb.contact.upsert.mockReset();
    mockWebhookEmit.mockReset();
    mockSendDoubleOptInConfirmationEmail.mockReset();
    mockLogger.warn.mockReset();
    mockLogger.error.mockReset();
  });

  it.each([
    {
      subscribed: false,
      unsubscribeReason: "UNSUBSCRIBED" as const,
    },
    {
      subscribed: true,
      unsubscribeReason: null,
    },
  ])(
    "emits contact.updated after setting subscribed to $subscribed",
    async ({ subscribed, unsubscribeReason }) => {
      const updatedAt = new Date("2026-02-09T00:00:00.000Z");
      mockDb.contact.update.mockResolvedValue({
        id: "contact_subscription",
        email: "alice@example.com",
        contactBookId: "book_1",
        subscribed,
        unsubscribeReason,
        properties: {},
        firstName: "Alice",
        lastName: "Smith",
        createdAt,
        updatedAt,
      });
      mockDb.contactBook.findUnique.mockResolvedValue({ teamId: 7 });

      const result = await updateContactSubscription({
        contactId: "contact_subscription",
        subscribed,
        unsubscribeReason,
      });

      expect(mockDb.contact.update).toHaveBeenCalledWith({
        where: { id: "contact_subscription" },
        data: { subscribed, unsubscribeReason },
      });
      expect(mockWebhookEmit).toHaveBeenCalledWith(7, "contact.updated", {
        id: "contact_subscription",
        email: "alice@example.com",
        contactBookId: "book_1",
        subscribed,
        properties: {},
        firstName: "Alice",
        lastName: "Smith",
        createdAt: createdAt.toISOString(),
        updatedAt: updatedAt.toISOString(),
      });
      expect(result.subscribed).toBe(subscribed);
    },
  );

  it("creates pending contacts and sends double opt-in confirmation", async () => {
    mockDb.contactBook.findUnique.mockResolvedValue({
      doubleOptInEnabled: true,
      teamId: 7,
    });
    mockDb.contact.findUnique.mockResolvedValue(null);
    mockDb.contact.upsert.mockResolvedValue({
      id: "contact_1",
      email: "alice@example.com",
      contactBookId: "book_1",
      subscribed: false,
      properties: {},
      firstName: "Alice",
      lastName: "Smith",
      createdAt,
      updatedAt: createdAt,
    });

    await addOrUpdateContact("book_1", { email: "alice@example.com" }, 7);

    const upsertArgs = mockDb.contact.upsert.mock.calls[0]?.[0];
    expect(upsertArgs.create.subscribed).toBe(false);
    expect(upsertArgs.create.unsubscribeReason).toBeNull();
    expect(mockSendDoubleOptInConfirmationEmail).toHaveBeenCalledWith({
      contactId: "contact_1",
      contactBookId: "book_1",
      teamId: 7,
    });
    expect(mockWebhookEmit).toHaveBeenCalledWith(
      7,
      "contact.created",
      expect.objectContaining({
        id: "contact_1",
        subscribed: false,
      }),
    );
  });

  it("creates subscribed contacts immediately when double opt-in is disabled", async () => {
    mockDb.contactBook.findUnique.mockResolvedValue({
      doubleOptInEnabled: false,
      teamId: 7,
    });
    mockDb.contact.findUnique.mockResolvedValue(null);
    mockDb.contact.upsert.mockResolvedValue({
      id: "contact_1",
      email: "alice@example.com",
      contactBookId: "book_1",
      subscribed: true,
      properties: {},
      firstName: null,
      lastName: null,
      createdAt,
      updatedAt: createdAt,
    });

    await addOrUpdateContact("book_1", { email: "alice@example.com" }, 7);

    const upsertArgs = mockDb.contact.upsert.mock.calls[0]?.[0];
    expect(upsertArgs.create.subscribed).toBe(true);
    expect(upsertArgs.create.unsubscribeReason).toBeNull();
    expect(mockSendDoubleOptInConfirmationEmail).not.toHaveBeenCalled();
  });

  it("stores unsubscribe reason when creating unsubscribed contacts", async () => {
    mockDb.contactBook.findUnique.mockResolvedValue({
      doubleOptInEnabled: false,
      teamId: 7,
    });
    mockDb.contact.findUnique.mockResolvedValue(null);
    mockDb.contact.upsert.mockResolvedValue({
      id: "contact_3",
      email: "carol@example.com",
      contactBookId: "book_1",
      subscribed: false,
      properties: {},
      firstName: null,
      lastName: null,
      createdAt,
      updatedAt: createdAt,
    });

    await addOrUpdateContact(
      "book_1",
      { email: "carol@example.com", subscribed: false },
      7,
    );

    const upsertArgs = mockDb.contact.upsert.mock.calls[0]?.[0];
    expect(upsertArgs.create).toMatchObject({
      subscribed: false,
      unsubscribeReason: "UNSUBSCRIBED",
    });
  });

  it("does not create pending contacts for explicit unsubscribes", async () => {
    mockDb.contactBook.findUnique.mockResolvedValue({
      doubleOptInEnabled: true,
      teamId: 7,
    });
    mockDb.contact.findUnique.mockResolvedValue(null);
    mockDb.contact.upsert.mockResolvedValue({
      id: "contact_5",
      email: "erin@example.com",
      contactBookId: "book_1",
      subscribed: false,
      properties: {},
      firstName: null,
      lastName: null,
      createdAt,
      updatedAt: createdAt,
    });

    await addOrUpdateContact(
      "book_1",
      { email: "erin@example.com", subscribed: false },
      7,
    );

    const upsertArgs = mockDb.contact.upsert.mock.calls[0]?.[0];
    expect(upsertArgs.create).toMatchObject({
      subscribed: false,
      unsubscribeReason: "UNSUBSCRIBED",
    });
    expect(mockSendDoubleOptInConfirmationEmail).not.toHaveBeenCalled();
  });

  it("does not re-subscribe contacts that already unsubscribed", async () => {
    mockDb.contactBook.findUnique.mockResolvedValue({
      doubleOptInEnabled: true,
      teamId: 7,
    });
    mockDb.contact.findUnique.mockResolvedValue({
      subscribed: false,
      unsubscribeReason: "manual",
    });
    mockDb.contact.upsert.mockResolvedValue({
      id: "contact_2",
      email: "bob@example.com",
      contactBookId: "book_1",
      subscribed: false,
      properties: {},
      firstName: null,
      lastName: null,
      createdAt,
      updatedAt: createdAt,
    });

    await addOrUpdateContact(
      "book_1",
      { email: "bob@example.com", subscribed: true },
      7,
    );

    const upsertArgs = mockDb.contact.upsert.mock.calls[0]?.[0];
    expect(upsertArgs.update).not.toHaveProperty("subscribed");
    expect(mockSendDoubleOptInConfirmationEmail).not.toHaveBeenCalled();
    expect(mockWebhookEmit).toHaveBeenCalledWith(
      7,
      "contact.updated",
      expect.objectContaining({ id: "contact_2" }),
    );
  });

  it("canonicalizes registered property keys when creating contacts", async () => {
    mockDb.contactBook.findUnique.mockResolvedValue({
      doubleOptInEnabled: false,
      teamId: 7,
      variables: ["company"],
    });
    mockDb.contact.findUnique.mockResolvedValue(null);
    mockDb.contact.upsert.mockResolvedValue({
      id: "contact_8",
      email: "frank@example.com",
      contactBookId: "book_1",
      subscribed: true,
      properties: { company: "Acme", tier: "gold" },
      firstName: null,
      lastName: null,
      createdAt,
      updatedAt: createdAt,
    });

    await addOrUpdateContact(
      "book_1",
      {
        email: "frank@example.com",
        properties: {
          Company: "Acme",
          tier: "gold",
        },
      },
      7,
    );

    const upsertArgs = mockDb.contact.upsert.mock.calls[0]?.[0];
    expect(upsertArgs.create.properties).toEqual({
      company: "Acme",
      tier: "gold",
    });
    expect(upsertArgs.update.properties).toEqual({
      company: "Acme",
      tier: "gold",
    });
  });

  it("preserves existing properties when upserting without properties", async () => {
    mockDb.contactBook.findUnique.mockResolvedValue({
      doubleOptInEnabled: false,
      teamId: 7,
      variables: ["company"],
    });
    mockDb.contact.findUnique.mockResolvedValue({
      subscribed: true,
      unsubscribeReason: null,
      properties: {
        company: "Acme",
        tier: "gold",
      },
    });
    mockDb.contact.upsert.mockResolvedValue({
      id: "contact_10",
      email: "preserve@example.com",
      contactBookId: "book_1",
      subscribed: true,
      properties: {
        company: "Acme",
        tier: "gold",
      },
      firstName: "Updated",
      lastName: null,
      createdAt,
      updatedAt: createdAt,
    });

    await addOrUpdateContact(
      "book_1",
      { email: "preserve@example.com", firstName: "Updated" },
      7,
    );

    const upsertArgs = mockDb.contact.upsert.mock.calls[0]?.[0];
    expect(upsertArgs.update).not.toHaveProperty("properties");
  });

  it("merges existing properties when upserting with partial properties", async () => {
    mockDb.contactBook.findUnique.mockResolvedValue({
      doubleOptInEnabled: false,
      teamId: 7,
      variables: ["company"],
    });
    mockDb.contact.findUnique.mockResolvedValue({
      subscribed: true,
      unsubscribeReason: null,
      properties: {
        Company: "Old Co",
        tier: "gold",
      },
    });
    mockDb.contact.upsert.mockResolvedValue({
      id: "contact_11",
      email: "merge@example.com",
      contactBookId: "book_1",
      subscribed: true,
      properties: {
        company: "New Co",
        tier: "gold",
      },
      firstName: null,
      lastName: null,
      createdAt,
      updatedAt: createdAt,
    });

    await addOrUpdateContact(
      "book_1",
      {
        email: "merge@example.com",
        properties: {
          company: "New Co",
        },
      },
      7,
    );

    const upsertArgs = mockDb.contact.upsert.mock.calls[0]?.[0];
    expect(upsertArgs.update.properties).toEqual({
      company: "New Co",
      tier: "gold",
    });
  });

  it("throws when contact book does not exist", async () => {
    mockDb.contactBook.findUnique.mockResolvedValue(null);

    await expect(
      addOrUpdateContact("missing-book", { email: "alice@example.com" }, 7),
    ).rejects.toThrow("Contact book not found");
    expect(mockDb.contact.upsert).not.toHaveBeenCalled();
  });

  it("persists contact when double opt-in email send fails", async () => {
    mockDb.contactBook.findUnique.mockResolvedValue({
      doubleOptInEnabled: true,
      teamId: 7,
    });
    mockDb.contact.findUnique.mockResolvedValue(null);
    mockDb.contact.upsert.mockResolvedValue({
      id: "contact_4",
      email: "dana@example.com",
      contactBookId: "book_1",
      subscribed: false,
      properties: {},
      firstName: null,
      lastName: null,
      createdAt,
      updatedAt: createdAt,
    });
    mockSendDoubleOptInConfirmationEmail.mockRejectedValue(
      new Error("send failed"),
    );

    await expect(
      addOrUpdateContact("book_1", { email: "dana@example.com" }, 7),
    ).resolves.toMatchObject({
      id: "contact_4",
    });
    expect(mockLogger.error).toHaveBeenCalledWith(
      expect.objectContaining({
        contactId: "contact_4",
        contactBookId: "book_1",
        teamId: 7,
      }),
      "[ContactService]: Failed to send double opt-in confirmation email",
    );
  });

  it("resends double opt-in confirmation for pending contacts", async () => {
    mockDb.contact.findFirst.mockResolvedValue({
      id: "contact_6",
      contactBookId: "book_1",
      subscribed: false,
      unsubscribeReason: null,
    });

    const result = await resendDoubleOptInConfirmationInContactBook(
      "contact_6",
      "book_1",
      7,
    );

    expect(mockSendDoubleOptInConfirmationEmail).toHaveBeenCalledWith({
      contactId: "contact_6",
      contactBookId: "book_1",
      teamId: 7,
    });
    expect(result).toMatchObject({ id: "contact_6" });
  });

  it("rejects resending confirmation for non-pending contacts", async () => {
    mockDb.contact.findFirst.mockResolvedValue({
      id: "contact_7",
      contactBookId: "book_1",
      subscribed: true,
      unsubscribeReason: null,
    });

    await expect(
      resendDoubleOptInConfirmationInContactBook("contact_7", "book_1", 7),
    ).rejects.toThrow(
      "Double opt-in confirmation can only be resent to pending contacts",
    );

    expect(mockSendDoubleOptInConfirmationEmail).not.toHaveBeenCalled();
  });

  it("returns null when resending confirmation for missing contact", async () => {
    mockDb.contact.findFirst.mockResolvedValue(null);

    await expect(
      resendDoubleOptInConfirmationInContactBook("missing", "book_1", 7),
    ).resolves.toBeNull();
    expect(mockSendDoubleOptInConfirmationEmail).not.toHaveBeenCalled();
  });

  it.each(["old@example.com", "new@example.com"])(
    "only clears confirmation when the address changes to %s",
    async (email) => {
      const contact = {
        id: "contact_9",
        email: "old@example.com",
        contactBookId: "book_1",
        doubleOptInConfirmedAt: createdAt,
        createdAt,
        updatedAt: createdAt,
      };
      mockDb.contact.findFirst.mockResolvedValue(contact);
      mockDb.contactBook.findUnique.mockResolvedValue({ variables: [] });
      mockDb.contact.update.mockImplementation(({ data }) => ({
        ...contact,
        ...data,
      }));

      const updated = await updateContactInContactBook(
        "contact_9",
        "book_1",
        { email },
        7,
      );

      expect(updated?.doubleOptInConfirmedAt).toBe(
        email === contact.email ? createdAt : null,
      );
    },
  );

  it("merges contact properties on update and canonicalizes registry variables", async () => {
    mockDb.contact.findFirst.mockResolvedValue({
      id: "contact_9",
      email: "grace@example.com",
      contactBookId: "book_1",
      subscribed: true,
      unsubscribeReason: null,
      properties: {
        Company: "Old Co",
        notes: "keep me",
      },
      createdAt,
      updatedAt: createdAt,
    });
    mockDb.contactBook.findUnique.mockResolvedValue({
      variables: ["company", "plan"],
    });
    mockDb.contact.update.mockResolvedValue({
      id: "contact_9",
      email: "grace@example.com",
      contactBookId: "book_1",
      subscribed: true,
      unsubscribeReason: null,
      properties: {
        company: "New Co",
        notes: "keep me",
      },
      createdAt,
      updatedAt: createdAt,
    });

    await updateContactInContactBook(
      "contact_9",
      "book_1",
      {
        properties: {
          company: "New Co",
        },
      },
      7,
    );

    expect(mockDb.contact.update).toHaveBeenCalledWith({
      where: {
        id: "contact_9",
        email: "grace@example.com",
      },
      data: {
        properties: {
          company: "New Co",
          notes: "keep me",
        },
      },
    });
  });
});
