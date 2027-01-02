import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultTheme } from "@usesend/email-editor/src/theme/tokens";
import { newBlockId } from "@usesend/email-editor/src/document/ids";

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

import {
  replaceVariables,
  sendBulkEmails,
  sendEmail,
} from "~/server/service/email-service";
import { UnsendApiError } from "~/server/public-api/api-error";

const templates = [
  {
    id: "tpl_team_1",
    teamId: 1,
    subject: "Hello {{name}}",
    content: null,
    html: "<p>welcome {{name}}</p>",
  },
  {
    id: "tpl_team_1_other",
    teamId: 1,
    subject: "Bye {{name}}",
    content: null,
    html: "<p>goodbye {{name}}</p>",
  },
  {
    id: "tpl_team_2",
    teamId: 2,
    subject: "Team 2 secret subject",
    content: JSON.stringify({ body: "team 2 secret body" }),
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
    it("renders a suppressed classic template before writing its subject", async () => {
      mockDb.template.findUnique.mockResolvedValueOnce({
        subject: "Hello {{name}}",
        content: JSON.stringify({
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [{ type: "variable", attrs: { id: "name" } }],
            },
          ],
        }),
      });
      mockCheckMultipleEmails.mockResolvedValue({ "a@example.com": true });
      await sendEmail({
        to: "a@example.com",
        from: "hello@example.com",
        teamId: 1,
        templateId: "welcome",
        variables: { name: "Ada" },
      });
      expect(mockDb.email.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          subject: "Hello Ada",
          html: expect.stringContaining("Ada"),
          latestStatus: "SUPPRESSED",
        }),
      });
      expect(mockQueueEmail).not.toHaveBeenCalled();
    });
    it.each([null, "", "<p> </p>"])(
      "rejects unusable template body %s even when suppressed",
      async (html) => {
        mockDb.template.findUnique.mockResolvedValueOnce({
          subject: "Hi",
          content: null,
          html,
        });
        mockCheckMultipleEmails.mockResolvedValue({ "a@example.com": true });
        await expect(
          sendEmail({
            to: "a@example.com",
            from: "hello@example.com",
            teamId: 1,
            templateId: "empty",
          }),
        ).rejects.toMatchObject({ code: "BAD_REQUEST" });
        expect(mockDb.email.create).not.toHaveBeenCalled();
      },
    );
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
    it("rejects a missing v2 button destination before writing a prior valid template", async () => {
      mockDb.template.findUnique.mockResolvedValueOnce({
        subject: "Welcome",
        content: JSON.stringify({
          type: "doc",
          schemaVersion: 2,
          rendererVersion: 2,
          sourceKind: "visual",
          theme: { base: defaultTheme, overrides: {} },
          content: [
            {
              type: "button",
              attrs: { blockId: newBlockId(), text: "Open", url: "{{url}}" },
            },
          ],
        }),
      });
      const common = {
        from: "hello@example.com",
        teamId: 1,
        templateId: "action",
      };
      await expect(
        sendBulkEmails([
          {
            ...common,
            to: "a@example.com",
            variables: { url: "https://example.test" },
          },
          { ...common, to: "b@example.com" },
        ]),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(mockDb.email.create).not.toHaveBeenCalled();
      expect(mockQueueBulk).not.toHaveBeenCalled();
    });
    it("derives full text for v2 templates while keeping explicit text", async () => {
      mockDb.template.findUnique.mockResolvedValueOnce({
        subject: "Welcome",
        content: JSON.stringify({
          type: "doc",
          schemaVersion: 2,
          rendererVersion: 2,
          sourceKind: "visual",
          theme: { base: defaultTheme, overrides: {} },
          content: [
            {
              type: "paragraph",
              attrs: { blockId: newBlockId() },
              content: [{ type: "text", text: "Hi {{name,fallback=friend}}" }],
            },
          ],
        }),
      });
      const common = {
        from: "hello@example.com",
        teamId: 1,
        templateId: "action",
      };
      const result = await sendBulkEmails([
        { ...common, to: "a@example.com", variables: { name: "Ada" } },
        { ...common, to: "b@example.com", text: "Explicit" },
      ]);
      expect(result.map((e) => e.text)).toEqual(["Hi Ada", "Explicit"]);
      expect(result[1]?.html).toContain("Hi friend");
    });
    it("prevalidates every expansion before writing a suppressed or queued row", async () => {
      const input = {
        teamId: 1,
        from: "hello@example.com",
        templateId: "tpl_team_1",
      };
      mockCheckMultipleEmails.mockResolvedValue({ "a@example.com": true });
      await expect(
        sendBulkEmails([
          { ...input, to: "a@example.com", variables: { name: "Ada" } },
          {
            ...input,
            to: "b@example.com",
            variables: { name: "Bad\r\nheader" },
          },
        ]),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(mockDb.template.findUnique).toHaveBeenCalledTimes(1);
      expect(mockDb.email.create).not.toHaveBeenCalled();
      expect(mockQueueBulk).not.toHaveBeenCalled();
    });
    it("preserves input order across suppressions without reusing personalized values", async () => {
      const input = {
        teamId: 1,
        from: "hello@example.com",
        templateId: "tpl_team_1",
      };
      mockCheckMultipleEmails.mockResolvedValue({ "b@example.com": true });
      const result = await sendBulkEmails([
        { ...input, to: "a@example.com", variables: { name: "Ada" } },
        { ...input, to: "b@example.com", variables: { name: "Bob" } },
      ]);
      expect(result.map((e) => e.subject)).toEqual(["Hello Ada", "Hello Bob"]);
      expect(mockDb.template.findUnique).toHaveBeenCalledTimes(1);
    });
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
      mockValidateApiKeyDomainAccess.mockImplementation(
        async (from: string) => {
          if (!from.endsWith("@a.com")) {
            throw new UnsendApiError({
              code: "FORBIDDEN",
              message: "API key does not have access to domain",
            });
          }
          return { id: 5, region: "us-east-1" };
        },
      );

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
});
