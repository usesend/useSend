import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  mockDb,
  mockQueueEmail,
  mockQueueBulk,
  mockValidateDomainFromEmail,
  mockValidateApiKeyDomainAccess,
  mockCheckMultipleEmails,
} = vi.hoisted(() => ({
  mockDb: {
    apiKey: {
      findUnique: vi.fn(),
    },
    template: {
      findUnique: vi.fn(),
    },
    email: {
      create: vi.fn(),
    },
    emailEvent: {
      create: vi.fn(),
    },
  },
  mockQueueEmail: vi.fn(),
  mockQueueBulk: vi.fn(),
  mockValidateDomainFromEmail: vi.fn(),
  mockValidateApiKeyDomainAccess: vi.fn(),
  mockCheckMultipleEmails: vi.fn(),
}));

vi.mock("~/server/db", () => ({
  db: mockDb,
}));

vi.mock("~/server/service/email-queue-service", () => ({
  EmailQueueService: {
    queueEmail: mockQueueEmail,
    queueBulk: mockQueueBulk,
  },
}));

vi.mock("~/server/service/domain-service", () => ({
  validateDomainFromEmail: mockValidateDomainFromEmail,
  validateApiKeyDomainAccess: mockValidateApiKeyDomainAccess,
}));

vi.mock("~/server/service/suppression-service", () => ({
  SuppressionService: {
    checkMultipleEmails: mockCheckMultipleEmails,
  },
}));

vi.mock("~/server/logger/log", () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock("@usesend/email-editor/src/renderer", () => ({
  EmailRenderer: class {
    constructor(
      private content: {
        content?: Array<{ content?: Array<{ text?: string }> }>;
      },
    ) {}

    async render({
      variableValues,
    }: {
      variableValues: Record<string, string>;
    }) {
      const body = this.content.content?.[0]?.content?.[0]?.text ?? "";
      return `<p>${body} ${variableValues.name}</p>`;
    }
  },
}));

import {
  replaceVariables,
  sendBulkEmails,
  sendEmail,
} from "~/server/service/email-service";
import { UnsendApiError } from "~/server/public-api/api-error";

const docWithText = (text: string) =>
  JSON.stringify({
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  });

const templates = [
  {
    id: "tpl_team_1",
    teamId: 1,
    subject: "Hello {{name}}",
    content: docWithText("welcome"),
  },
  {
    id: "tpl_team_1_other",
    teamId: 1,
    subject: "Bye {{name}}",
    content: docWithText("goodbye"),
  },
  {
    id: "tpl_team_2",
    teamId: 2,
    subject: "Team 2 secret subject",
    content: docWithText("team 2 secret body"),
  },
];

describe("replaceVariables", () => {
  it("substitutes variables", () => {
    expect(
      replaceVariables("keep {{name}} and {{code}} and {{name}}", {
        name: "Ada",
        code: "1234",
      }),
    ).toBe("keep Ada and 1234 and Ada");
  });

  it("leaves unknown placeholders untouched", () => {
    expect(replaceVariables("Hi {{name}} {{other}}", { name: "Ada" })).toBe(
      "Hi Ada {{other}}",
    );
  });

  it.each([".*", "name|code", "[", "(a+)+"])(
    "treats the key %s literally",
    (key) => {
      expect(
        replaceVariables(`keep {{name}} and {{code}} {{${key}}}`, {
          [key]: "X",
        }),
      ).toBe("keep {{name}} and {{code}} X");
    },
  );

  it("handles pathological keys quickly", () => {
    const subject = `{{${"a".repeat(5000)}!`;
    const start = performance.now();

    expect(replaceVariables(subject, { "(a+)+": "x" })).toBe(subject);
    expect(performance.now() - start).toBeLessThan(100);
  });

  it.each(["$&", "$`", "$'", "$$", "$1"])(
    "inserts the value %s literally",
    (value) => {
      expect(replaceVariables("SECRET-{{name}}-END", { name: value })).toBe(
        `SECRET-${value}-END`,
      );
    },
  );
});

describe("email-service templates", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mockDb.template.findUnique.mockImplementation(
      async ({ where }: { where: { id: string; teamId: number } }) =>
        templates.find(
          (template) =>
            template.id === where.id && template.teamId === where.teamId,
        ) ?? null,
    );
    mockDb.email.create.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        id: `email_${mockDb.email.create.mock.calls.length}`,
        ...data,
      }),
    );
    mockValidateDomainFromEmail.mockResolvedValue({
      id: 10,
      region: "us-east-1",
    });
    mockCheckMultipleEmails.mockResolvedValue({});
  });

  describe("sendEmail", () => {
    it("renders a template owned by the sending team", async () => {
      await sendEmail({
        to: "user@example.com",
        from: "hello@example.com",
        templateId: "tpl_team_1",
        variables: { name: "Ada" },
        teamId: 1,
      });

      expect(mockDb.template.findUnique).toHaveBeenCalledWith({
        where: { id: "tpl_team_1", teamId: 1 },
      });
      expect(mockDb.email.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          subject: "Hello Ada",
          html: "<p>welcome Ada</p>",
          teamId: 1,
        }),
      });
    });

    it("keeps malformed template content out of errors logged by the API", async () => {
      mockDb.template.findUnique.mockResolvedValueOnce({
        ...templates[0],
        content: "private@example.com",
      });

      await expect(
        sendEmail({
          to: "user@example.com",
          from: "hello@example.com",
          templateId: "tpl_team_1",
          teamId: 1,
        }),
      ).rejects.toThrow(/^Invalid template content JSON$/);
    });

    it("rejects a template that belongs to another team", async () => {
      const promise = sendEmail({
        to: "user@example.com",
        from: "hello@example.com",
        subject: "Own subject",
        html: "<p>Own body</p>",
        templateId: "tpl_team_2",
        teamId: 1,
      });

      await expect(promise).rejects.toBeInstanceOf(UnsendApiError);
      await expect(promise).rejects.toMatchObject({
        code: "NOT_FOUND",
        message: "Template not found",
      });
      expect(mockDb.email.create).not.toHaveBeenCalled();
      expect(mockQueueEmail).not.toHaveBeenCalled();
    });
  });

  describe("sendEmail without storing the body", () => {
    it("queues the body with the job instead of storing it", async () => {
      await sendEmail({
        to: "user@example.com",
        from: "hello@example.com",
        subject: "Sign in",
        text: "Your code: ABC123",
        html: "<p>ABC123</p>",
        teamId: 1,
        storeBody: false,
      });

      const { data } = mockDb.email.create.mock.calls[0]![0];
      expect(data.subject).toBe("Sign in");
      expect(data.text).toBeUndefined();
      expect(data.html).toBeUndefined();
      expect(mockQueueEmail).toHaveBeenCalledWith(
        "email_1",
        1,
        "us-east-1",
        true,
        undefined,
        undefined,
        { text: "Your code: ABC123", html: "<p>ABC123</p>" },
      );
    });

    it("doesn't store the body of a suppressed email either", async () => {
      mockCheckMultipleEmails.mockResolvedValue({ "user@example.com": true });

      await sendEmail({
        to: "user@example.com",
        from: "hello@example.com",
        subject: "Sign in",
        text: "Your code: ABC123",
        html: "<p>ABC123</p>",
        teamId: 1,
        storeBody: false,
      });

      const { data } = mockDb.email.create.mock.calls[0]![0];
      expect(data.latestStatus).toBe("SUPPRESSED");
      expect(data.text).toBeUndefined();
      expect(data.html).toBeUndefined();
      expect(mockQueueEmail).not.toHaveBeenCalled();
    });

    it("stores the body by default", async () => {
      await sendEmail({
        to: "user@example.com",
        from: "hello@example.com",
        subject: "Hi",
        text: "Hi",
        html: "<p>Hi</p>",
        teamId: 1,
      });

      expect(mockDb.email.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ text: "Hi", html: "<p>Hi</p>" }),
      });
      expect(mockQueueEmail.mock.calls[0]![6]).toBeUndefined();
    });
  });

  describe("sendBulkEmails", () => {
    it("renders each email with its own team template", async () => {
      await sendBulkEmails([
        {
          to: "a@example.com",
          from: "hello@example.com",
          templateId: "tpl_team_1",
          variables: { name: "Ada" },
          teamId: 1,
        },
        {
          to: "b@example.com",
          from: "hello@example.com",
          templateId: "tpl_team_1_other",
          variables: { name: "Bob" },
          teamId: 1,
        },
      ]);

      expect(mockDb.email.create).toHaveBeenNthCalledWith(1, {
        data: expect.objectContaining({
          subject: "Hello Ada",
          html: "<p>welcome Ada</p>",
        }),
      });
      expect(mockDb.email.create).toHaveBeenNthCalledWith(2, {
        data: expect.objectContaining({
          subject: "Bye Bob",
          html: "<p>goodbye Bob</p>",
        }),
      });
    });

    it("rejects the batch before creating emails when a template belongs to another team", async () => {
      mockCheckMultipleEmails.mockResolvedValue({ "b@example.com": true });

      await expect(
        sendBulkEmails([
          {
            to: "a@example.com",
            from: "hello@example.com",
            templateId: "tpl_team_1",
            teamId: 1,
          },
          {
            to: "b@example.com",
            from: "hello@example.com",
            subject: "Own subject",
            html: "<p>Own body</p>",
            templateId: "tpl_team_2",
            teamId: 1,
          },
        ]),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });

      expect(mockDb.email.create).not.toHaveBeenCalled();
      expect(mockQueueBulk).not.toHaveBeenCalled();
    });
    it("rejects the batch before creating emails when a domain-restricted key sends from another domain", async () => {
      const restrictedKey = { id: 11, domainId: 5, domain: { name: "a.com" } };
      mockDb.apiKey.findUnique.mockResolvedValue(restrictedKey);
      mockCheckMultipleEmails.mockResolvedValue({ "b@example.com": true });
      mockValidateApiKeyDomainAccess.mockImplementation(async (from: string) => {
        if (!from.endsWith("@a.com")) {
          throw new UnsendApiError({
            code: "FORBIDDEN",
            message: "API key does not have access to domain",
          });
        }
        return { id: 5, region: "us-east-1" };
      });

      await expect(
        sendBulkEmails([
          {
            to: "a@example.com",
            from: "hello@a.com",
            subject: "Hi",
            html: "<p>Hi</p>",
            teamId: 1,
            apiKeyId: 11,
          },
          {
            to: "b@example.com",
            from: "hello@b.com",
            subject: "Hi",
            html: "<p>Hi</p>",
            teamId: 1,
            apiKeyId: 11,
          },
        ]),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });

      expect(mockDb.apiKey.findUnique).toHaveBeenCalledTimes(1);
      expect(mockValidateApiKeyDomainAccess).toHaveBeenCalledWith(
        "hello@b.com",
        1,
        restrictedKey,
      );
      expect(mockDb.email.create).not.toHaveBeenCalled();
      expect(mockQueueBulk).not.toHaveBeenCalled();
    });

    it("does not add a domain check for unrestricted keys", async () => {
      mockDb.apiKey.findUnique.mockResolvedValue({ id: 12, domainId: null });

      await sendBulkEmails([
        {
          to: "a@example.com",
          from: "hello@example.com",
          subject: "Hi",
          html: "<p>Hi</p>",
          teamId: 1,
          apiKeyId: 12,
        },
      ]);

      expect(mockValidateApiKeyDomainAccess).not.toHaveBeenCalled();
      expect(mockDb.email.create).toHaveBeenCalledTimes(1);
    });
  });

  describe("sendEmail suppressed template emails", () => {
    it("renders template subject and html before recording a suppressed email", async () => {
      mockCheckMultipleEmails.mockResolvedValue({ "suppressed@example.com": true });
      mockDb.email.create.mockResolvedValue({ id: "email_suppressed_tpl" });
      mockDb.emailEvent.create.mockResolvedValue({ id: "event_suppressed_tpl" });

      const result = await sendEmail({
        to: "suppressed@example.com",
        from: "hello@example.com",
        templateId: "tpl_team_1",
        variables: { name: "Ada" },
        teamId: 1,
      });

      expect(result).toEqual({ id: "email_suppressed_tpl" });
      expect(mockDb.email.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            subject: "Hello Ada",
            html: "<p>welcome Ada</p>",
            latestStatus: "SUPPRESSED",
          }),
        }),
      );
      expect(mockQueueEmail).not.toHaveBeenCalled();
    });

    it.each([
      null,
      "   ",
      "null",
      "123",
      '"hello"',
      "[1]",
      "{}",
      JSON.stringify({ type: "doc" }),
      JSON.stringify({ foo: "bar" }),
      JSON.stringify({ type: "doc", content: [] }),
      JSON.stringify({ type: "doc", content: "not-an-array" }),
      JSON.stringify({ type: "doc", content: [null, []] }),
      JSON.stringify({
        type: "doc",
        content: [{ type: "paragraph", attrs: { textAlign: null } }],
      }),
      JSON.stringify({
        type: "doc",
        content: [{ type: "paragraph", text: "Ignored" }],
      }),
      JSON.stringify({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text: "   " }] }],
      }),
      JSON.stringify({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text" }] }],
      }),
    ])(
      "rejects template-only sendEmail when template content is empty or non-renderable (%j)",
      async (emptyContent) => {
        mockCheckMultipleEmails.mockResolvedValue({ "suppressed@example.com": true });
        mockDb.template.findUnique.mockResolvedValueOnce({
          id: "tpl_empty",
          teamId: 1,
          subject: "Empty",
          content: emptyContent,
        });

        await expect(
          sendEmail({
            to: "suppressed@example.com",
            from: "hello@example.com",
            templateId: "tpl_empty",
            teamId: 1,
          }),
        ).rejects.toMatchObject({
          code: "BAD_REQUEST",
          message: "Either text or html is required",
        });
        expect(mockDb.email.create).not.toHaveBeenCalled();
        expect(mockQueueEmail).not.toHaveBeenCalled();
      },
    );

    it("renders single-char text alongside empty siblings and supported leaf nodes", async () => {
      mockDb.template.findUnique
        .mockResolvedValueOnce({
          id: "tpl_leaf",
          teamId: 1,
          subject: "Button {{name}}",
          content: JSON.stringify({
            type: "doc",
            content: [{ type: "button", attrs: { text: "Verify", url: "https://example.com" } }],
          }),
        })
        .mockResolvedValueOnce({
          id: "tpl_mixed",
          teamId: 1,
          subject: "Short",
          content: JSON.stringify({
            type: "doc",
            content: [
              { type: "paragraph", attrs: { textAlign: null } },
              { type: "paragraph", content: [{ type: "text", text: "x" }] },
            ],
          }),
        });

      await sendEmail({
        to: "user@example.com",
        from: "hello@example.com",
        templateId: "tpl_leaf",
        variables: { name: "Ada" },
        teamId: 1,
      });
      await sendEmail({
        to: "user@example.com",
        from: "hello@example.com",
        templateId: "tpl_mixed",
        teamId: 1,
      });

      expect(mockDb.email.create).toHaveBeenCalledTimes(2);
      expect(mockQueueEmail).toHaveBeenCalledTimes(2);
    });

    it("preserves caller-provided html when a template has cleared-editor content", async () => {
      mockDb.template.findUnique.mockResolvedValueOnce({
        id: "tpl_empty",
        teamId: 1,
        subject: "Subject {{name}}",
        content: JSON.stringify({
          type: "doc",
          content: [{ type: "paragraph", attrs: { textAlign: null } }],
        }),
      });

      await sendEmail({
        to: "user@example.com",
        from: "hello@example.com",
        templateId: "tpl_empty",
        variables: { name: "Ada" },
        html: "<p>Fallback HTML</p>",
        teamId: 1,
      });

      expect(mockDb.email.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            subject: "Subject Ada",
            html: "<p>Fallback HTML</p>",
          }),
        }),
      );
      expect(mockQueueEmail).toHaveBeenCalledTimes(1);
    });

    it("rejects sendBulkEmails before creating any records when an item uses an empty template without body", async () => {
      mockDb.template.findUnique
        .mockResolvedValueOnce(templates[0])
        .mockResolvedValueOnce({
          id: "tpl_empty",
          teamId: 1,
          subject: "Draft",
          content: "",
        });

      await expect(
        sendBulkEmails([
          {
            to: "ok@example.com",
            from: "hello@example.com",
            templateId: "tpl_team_1",
            variables: { name: "Ada" },
            teamId: 1,
          },
          {
            to: "blank@example.com",
            from: "hello@example.com",
            templateId: "tpl_empty",
            teamId: 1,
          },
        ]),
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: "Either text or html is required for email to blank@example.com",
      });

      expect(mockDb.email.create).not.toHaveBeenCalled();
      expect(mockQueueBulk).not.toHaveBeenCalled();
    });

    it("preserves caller-provided html for suppressed and active emails in sendBulkEmails with empty template", async () => {
      mockCheckMultipleEmails
        .mockResolvedValueOnce({ "suppressed@example.com": true })
        .mockResolvedValueOnce({});
      mockDb.template.findUnique.mockResolvedValue({
        id: "tpl_empty",
        teamId: 1,
        subject: "Batch {{name}}",
        content: null,
      });

      await sendBulkEmails([
        {
          to: "suppressed@example.com",
          from: "hello@example.com",
          templateId: "tpl_empty",
          variables: { name: "Sup" },
          html: "<p>Sup fallback</p>",
          teamId: 1,
        },
        {
          to: "active@example.com",
          from: "hello@example.com",
          templateId: "tpl_empty",
          variables: { name: "Act" },
          html: "<p>Act fallback</p>",
          teamId: 1,
        },
        {
          to: "textonly@example.com",
          from: "hello@example.com",
          subject: "Plain",
          text: "Plain fallback",
          teamId: 1,
        },
      ]);

      expect(mockDb.email.create).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({
          data: expect.objectContaining({
            subject: "Batch Sup",
            html: "<p>Sup fallback</p>",
            latestStatus: "SUPPRESSED",
          }),
        }),
      );
      expect(mockDb.email.create).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          data: expect.objectContaining({
            subject: "Batch Act",
            html: "<p>Act fallback</p>",
            latestStatus: "QUEUED",
          }),
        }),
      );
      expect(mockDb.email.create).toHaveBeenNthCalledWith(
        3,
        expect.objectContaining({
          data: expect.objectContaining({
            subject: "Plain",
            text: "Plain fallback",
            latestStatus: "QUEUED",
          }),
        }),
      );
      expect(mockQueueBulk).toHaveBeenCalledTimes(1);
    });
  });
});
