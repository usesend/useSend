import { beforeEach, describe, expect, it, vi } from "vitest";
import { DomainStatus, type Domain } from "@prisma/client";

const {
  mockDb,
  mockSes,
  mockGetSetting,
  mockCheckDomainLimit,
  mockWebhookEmit,
  mockRedis,
} = vi.hoisted(() => ({
  mockDb: {
    domain: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    apiKey: {
      deleteMany: vi.fn(),
    },
    $transaction: vi.fn(),
  },
  mockSes: {
    listDomainIdentities: vi.fn(),
    getDomainIdentity: vi.fn(),
    associateDomainWithTenant: vi.fn(),
    deleteDomain: vi.fn(),
  },
  mockGetSetting: vi.fn(),
  mockCheckDomainLimit: vi.fn(),
  mockWebhookEmit: vi.fn(),
  mockRedis: {
    mget: vi.fn(),
    set: vi.fn(),
    del: vi.fn(),
  },
}));

vi.mock("dns", () => ({
  default: {
    resolveTxt: (_name: string, cb: CallableFunction) =>
      cb(null, [["v=DMARC1; p=none;"]]),
  },
}));

vi.mock("~/server/db", () => ({ db: mockDb }));

vi.mock("~/server/aws/ses", () => mockSes);

vi.mock("~/server/service/ses-settings-service", () => ({
  SesSettingsService: { getSetting: mockGetSetting },
}));

vi.mock("~/server/service/limit-service", () => ({
  LimitService: {
    checkDomainLimit: mockCheckDomainLimit,
  },
}));

vi.mock("~/server/service/plan-limit-lock", () => ({
  withPlanLimitLock: (
    _teamId: number,
    _resource: string,
    fn: () => Promise<unknown>,
  ) => fn(),
}));

vi.mock("~/server/service/webhook-service", () => ({
  WebhookService: { emit: mockWebhookEmit },
}));

vi.mock("~/server/redis", () => ({
  getRedis: () => mockRedis,
  redisKey: (key: string) => key,
}));

vi.mock("~/server/mailer", () => ({ sendMail: vi.fn() }));

vi.mock("~/server/email-templates", () => ({
  renderDomainVerificationStatusEmail: vi.fn(),
}));

vi.mock("~/server/logger/log", () => ({
  logger: { error: vi.fn(), info: vi.fn() },
}));

import {
  deleteDomain,
  importDomainIdentities,
  listImportableDomainIdentities,
  refreshDomainVerification,
} from "~/server/service/domain-service";

const createdAt = new Date("2026-03-01T00:00:00.000Z");

function createDomain(overrides: Partial<Domain> = {}): Domain {
  return {
    id: 42,
    name: "example.com",
    teamId: 7,
    status: DomainStatus.SUCCESS,
    region: "eu-central-1",
    clickTracking: false,
    openTracking: false,
    publicKey: "",
    dkimSelector: null,
    dkimStatus: DomainStatus.SUCCESS,
    spfDetails: null,
    dmarcAdded: false,
    errorMessage: null,
    subdomain: null,
    sesTenantId: null,
    isVerifying: false,
    createdAt,
    updatedAt: createdAt,
    dkimSigningType: "EASY_DKIM",
    dkimTokens: ["tok1", "tok2", "tok3"],
    dkimHostedZone: "dkim.amazonses.com",
    mailFromDomain: null,
    isImported: true,
    ...overrides,
  };
}

function easyDkimIdentity({
  mailFromDomain,
}: { mailFromDomain?: string } = {}) {
  return {
    IdentityType: "DOMAIN",
    VerificationStatus: "SUCCESS",
    DkimAttributes: {
      SigningAttributesOrigin: "AWS_SES",
      Status: "SUCCESS",
      Tokens: ["tok1", "tok2", "tok3"],
      SigningHostedZone: "dkim.amazonses.com",
    },
    MailFromAttributes: mailFromDomain
      ? { MailFromDomain: mailFromDomain, MailFromDomainStatus: "SUCCESS" }
      : { MailFromDomain: undefined, MailFromDomainStatus: undefined },
  };
}

describe("importing existing SES identities", () => {
  beforeEach(() => {
    for (const fn of [
      ...Object.values(mockDb.domain),
      mockDb.apiKey.deleteMany,
      mockDb.$transaction,
      ...Object.values(mockSes),
      mockGetSetting,
      mockWebhookEmit,
      ...Object.values(mockRedis),
    ]) {
      fn.mockReset();
    }

    mockGetSetting.mockResolvedValue({ region: "eu-central-1" });
    mockCheckDomainLimit.mockResolvedValue({ isLimitReached: false });
    mockDb.domain.findFirst.mockResolvedValue(null);
    mockDb.domain.create.mockImplementation(({ data }) =>
      Promise.resolve(createDomain({ id: 100, dmarcAdded: false, ...data })),
    );
    mockRedis.mget.mockResolvedValue([null, null, null]);
  });

  describe("listImportableDomainIdentities", () => {
    it("lists identities no team has yet, sorted by name", async () => {
      mockSes.listDomainIdentities.mockResolvedValue([
        {
          IdentityName: "zeta.com",
          VerificationStatus: "SUCCESS",
          SendingEnabled: true,
        },
        {
          IdentityName: "Known.com",
          VerificationStatus: "SUCCESS",
          SendingEnabled: true,
        },
        {
          IdentityName: "alpha.com",
          VerificationStatus: "PENDING",
          SendingEnabled: false,
        },
      ]);
      mockDb.domain.findMany.mockResolvedValue([{ name: "known.com" }]);

      const result = await listImportableDomainIdentities("eu-central-1");

      expect(mockDb.domain.findMany).toHaveBeenCalledWith({
        where: {
          name: {
            in: ["zeta.com", "Known.com", "alpha.com"],
            mode: "insensitive",
          },
        },
        select: { name: true },
      });
      expect(result).toEqual([
        {
          name: "alpha.com",
          verificationStatus: DomainStatus.PENDING,
          sendingEnabled: false,
        },
        {
          name: "zeta.com",
          verificationStatus: DomainStatus.SUCCESS,
          sendingEnabled: true,
        },
      ]);
    });

    it("rejects regions without an SES setup", async () => {
      mockGetSetting.mockResolvedValue(null);

      await expect(
        listImportableDomainIdentities("eu-central-1"),
      ).rejects.toThrow("SES is not set up for region eu-central-1");
      expect(mockSes.listDomainIdentities).not.toHaveBeenCalled();
    });
  });

  describe("importDomainIdentities", () => {
    it("keeps Easy DKIM and a custom MAIL FROM domain", async () => {
      mockSes.getDomainIdentity.mockResolvedValue(
        easyDkimIdentity({ mailFromDomain: "bounce.example.com" }),
      );

      const { imported, failed } = await importDomainIdentities(
        7,
        "eu-central-1",
        ["Example.com"],
      );

      expect(failed).toEqual([]);
      expect(mockDb.domain.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          name: "example.com",
          teamId: 7,
          region: "eu-central-1",
          publicKey: "",
          isImported: true,
          dkimSigningType: "EASY_DKIM",
          dkimTokens: ["tok1", "tok2", "tok3"],
          dkimHostedZone: "dkim.amazonses.com",
          mailFromDomain: "bounce.example.com",
          status: DomainStatus.SUCCESS,
          dkimStatus: "SUCCESS",
          spfDetails: "SUCCESS",
        }),
      });
      expect(imported[0]?.dnsRecords).toEqual([
        expect.objectContaining({ type: "MX", name: "bounce" }),
        expect.objectContaining({
          type: "CNAME",
          name: "tok1._domainkey",
          value: "tok1.dkim.amazonses.com",
        }),
        expect.objectContaining({
          type: "CNAME",
          name: "tok2._domainkey",
          value: "tok2.dkim.amazonses.com",
        }),
        expect.objectContaining({
          type: "CNAME",
          name: "tok3._domainkey",
          value: "tok3.dkim.amazonses.com",
        }),
        expect.objectContaining({ type: "TXT", name: "bounce" }),
        expect.objectContaining({ type: "TXT", name: "_dmarc" }),
      ]);
      expect(mockSes.associateDomainWithTenant).not.toHaveBeenCalled();
      expect(mockWebhookEmit).toHaveBeenCalledWith(
        7,
        "domain.created",
        expect.objectContaining({ name: "example.com" }),
        { domainId: 100 },
      );
    });

    it("shows no MX or SPF records when SES uses its own MAIL FROM domain", async () => {
      mockSes.getDomainIdentity.mockResolvedValue(easyDkimIdentity());

      const { imported } = await importDomainIdentities(7, "eu-central-1", [
        "example.com",
      ]);

      const types = imported[0]?.dnsRecords.map((record) => record.type);
      expect(types).toEqual(["CNAME", "CNAME", "CNAME", "TXT"]);
      expect(imported[0]?.dnsRecords.at(-1)?.name).toBe("_dmarc");
    });

    it("names records relative to the base domain for subdomain identities", async () => {
      mockSes.getDomainIdentity.mockResolvedValue(
        easyDkimIdentity({ mailFromDomain: "mail.news.example.com" }),
      );

      const { imported } = await importDomainIdentities(7, "eu-central-1", [
        "news.example.com",
      ]);

      expect(mockDb.domain.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ subdomain: "news" }),
      });
      const names = imported[0]?.dnsRecords.map((record) => record.name);
      expect(names).toEqual([
        "mail.news",
        "tok1._domainkey.news",
        "tok2._domainkey.news",
        "tok3._domainkey.news",
        "mail.news",
        "_dmarc",
      ]);
    });

    it("keeps an identity's own DKIM key without knowing its public key", async () => {
      mockSes.getDomainIdentity.mockResolvedValue({
        ...easyDkimIdentity(),
        DkimAttributes: {
          SigningAttributesOrigin: "EXTERNAL",
          Status: "SUCCESS",
          Tokens: ["legacy"],
        },
      });

      const { imported } = await importDomainIdentities(7, "eu-central-1", [
        "example.com",
      ]);

      expect(mockDb.domain.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          dkimSigningType: "BYODKIM",
          dkimSelector: "legacy",
          dkimTokens: [],
          dkimHostedZone: null,
        }),
      });
      expect(imported[0]?.dnsRecords[0]).toMatchObject({
        type: "TXT",
        name: "legacy._domainkey",
        value: "",
      });
    });

    it("imports the rest when one name is already in useSend", async () => {
      mockDb.domain.findFirst.mockImplementation(({ where }) =>
        Promise.resolve(where.name.equals === "taken.com" ? { id: 5 } : null),
      );
      mockSes.getDomainIdentity.mockResolvedValue(easyDkimIdentity());

      const { imported, failed } = await importDomainIdentities(
        7,
        "eu-central-1",
        ["taken.com", "free.com"],
      );

      expect(failed).toEqual([
        { name: "taken.com", error: "Domain is already added to useSend" },
      ]);
      expect(imported.map((domain) => domain.name)).toEqual(["free.com"]);
      expect(mockSes.getDomainIdentity).toHaveBeenCalledTimes(1);
      expect(mockSes.getDomainIdentity).toHaveBeenCalledWith(
        "free.com",
        "eu-central-1",
      );
    });

    it("reports identities that do not exist in the region", async () => {
      mockSes.getDomainIdentity.mockRejectedValue(
        new Error("Email identity missing.com does not exist."),
      );

      const { imported, failed } = await importDomainIdentities(
        7,
        "eu-central-1",
        ["missing.com"],
      );

      expect(imported).toEqual([]);
      expect(failed).toEqual([
        {
          name: "missing.com",
          error: "Email identity missing.com does not exist.",
        },
      ]);
      expect(mockDb.domain.create).not.toHaveBeenCalled();
    });

    it("associates the identity with the team's SES tenant", async () => {
      mockSes.getDomainIdentity.mockResolvedValue(easyDkimIdentity());

      await importDomainIdentities(
        7,
        "eu-central-1",
        ["example.com"],
        "tenant_7",
      );

      expect(mockSes.associateDomainWithTenant).toHaveBeenCalledWith(
        "example.com",
        "eu-central-1",
        "tenant_7",
      );
      expect(mockDb.domain.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ sesTenantId: "tenant_7" }),
      });
    });

    it("removes the tenant association again when saving the domain fails", async () => {
      mockSes.getDomainIdentity.mockResolvedValue(
        easyDkimIdentity({ mailFromDomain: "Bounce.Example.com" }),
      );
      mockDb.domain.create.mockRejectedValue(new Error("Unique constraint"));
      mockSes.deleteDomain.mockResolvedValue(true);

      const { imported, failed } = await importDomainIdentities(
        7,
        "eu-central-1",
        ["example.com"],
        "tenant_7",
      );

      expect(imported).toEqual([]);
      expect(failed).toEqual([
        { name: "example.com", error: "Unique constraint" },
      ]);
      expect(mockSes.deleteDomain).toHaveBeenCalledWith(
        "example.com",
        "eu-central-1",
        "tenant_7",
        { keepIdentity: true },
      );
      // MAIL FROM domains are stored lowercased so record names stay relative.
      expect(mockDb.domain.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          mailFromDomain: "bounce.example.com",
        }),
      });
    });
  });

  describe("deleteDomain", () => {
    it.each([
      { isImported: true, keepIdentity: true },
      { isImported: false, keepIdentity: false },
    ])(
      "keeps the SES identity only for imported domains (isImported: $isImported)",
      async ({ isImported, keepIdentity }) => {
        const domain = createDomain({ isImported });
        mockDb.domain.findUnique.mockResolvedValue(domain);
        mockSes.deleteDomain.mockResolvedValue(true);
        mockDb.$transaction.mockResolvedValue([{ count: 0 }, domain]);

        await deleteDomain(domain.id);

        expect(mockSes.deleteDomain).toHaveBeenCalledWith(
          "example.com",
          "eu-central-1",
          undefined,
          { keepIdentity },
        );
      },
    );
  });

  describe("refreshDomainVerification", () => {
    it("stops verifying an imported domain without a custom MAIL FROM", async () => {
      const domain = createDomain({ isVerifying: true });
      mockSes.getDomainIdentity.mockResolvedValue(easyDkimIdentity());
      mockDb.domain.update.mockImplementation(({ data }) =>
        Promise.resolve({ ...domain, ...data }),
      );

      const result = await refreshDomainVerification(domain);

      expect(mockDb.domain.update).toHaveBeenCalledWith({
        where: { id: 42 },
        data: expect.objectContaining({
          isVerifying: false,
          mailFromDomain: null,
          dkimTokens: ["tok1", "tok2", "tok3"],
        }),
      });
      expect(result.dnsRecords.map((record) => record.type)).toEqual([
        "CNAME",
        "CNAME",
        "CNAME",
        "TXT",
      ]);
    });

    it("stops verifying a verified imported domain that has no DKIM set up", async () => {
      const domain = createDomain({ isVerifying: true });
      mockSes.getDomainIdentity.mockResolvedValue({
        ...easyDkimIdentity(),
        DkimAttributes: {
          SigningAttributesOrigin: "AWS_SES",
          Status: "NOT_STARTED",
          Tokens: [],
        },
      });
      mockDb.domain.update.mockImplementation(({ data }) =>
        Promise.resolve({ ...domain, ...data }),
      );

      await refreshDomainVerification(domain);

      expect(mockDb.domain.update).toHaveBeenCalledWith({
        where: { id: 42 },
        data: expect.objectContaining({
          status: DomainStatus.SUCCESS,
          isVerifying: false,
        }),
      });
    });

    it("keeps verifying an imported domain that SES has not verified yet", async () => {
      const domain = createDomain({
        status: DomainStatus.PENDING,
        isVerifying: true,
      });
      mockSes.getDomainIdentity.mockResolvedValue({
        ...easyDkimIdentity(),
        VerificationStatus: "PENDING",
      });
      mockDb.domain.update.mockImplementation(({ data }) =>
        Promise.resolve({ ...domain, ...data }),
      );

      await refreshDomainVerification(domain);

      expect(mockDb.domain.update).toHaveBeenCalledWith({
        where: { id: 42 },
        data: expect.objectContaining({ isVerifying: true }),
      });
    });

    it("picks up a MAIL FROM domain added in SES after the import", async () => {
      const domain = createDomain({ isVerifying: true });
      mockSes.getDomainIdentity.mockResolvedValue(
        easyDkimIdentity({ mailFromDomain: "bounce.example.com" }),
      );
      mockDb.domain.update.mockImplementation(({ data }) =>
        Promise.resolve({ ...domain, ...data }),
      );

      const result = await refreshDomainVerification(domain);

      expect(mockDb.domain.update).toHaveBeenCalledWith({
        where: { id: 42 },
        data: expect.objectContaining({
          mailFromDomain: "bounce.example.com",
          spfDetails: "SUCCESS",
        }),
      });
      expect(result.dnsRecords[0]).toMatchObject({
        type: "MX",
        name: "bounce",
      });
    });

    it("leaves domains created by useSend unchanged", async () => {
      const domain = createDomain({
        isImported: false,
        isVerifying: true,
        dkimSigningType: "BYODKIM",
        dkimTokens: [],
        dkimHostedZone: null,
        dkimSelector: "usesend",
        publicKey: "public-key",
      });
      mockSes.getDomainIdentity.mockResolvedValue({
        ...easyDkimIdentity(),
        DkimAttributes: {
          SigningAttributesOrigin: "EXTERNAL",
          Status: "SUCCESS",
          Tokens: ["usesend"],
        },
      });
      mockDb.domain.update.mockImplementation(({ data }) =>
        Promise.resolve({ ...domain, ...data }),
      );

      const result = await refreshDomainVerification(domain);

      const updateData = mockDb.domain.update.mock.calls[0]?.[0].data;
      expect(updateData).not.toHaveProperty("dkimSigningType");
      expect(updateData).not.toHaveProperty("mailFromDomain");
      // No MAIL FROM status yet, so a created domain keeps verifying.
      expect(updateData.isVerifying).toBe(true);
      expect(result.dnsRecords.map((record) => record.name)).toEqual([
        "mail",
        "usesend._domainkey",
        "mail",
        "_dmarc",
      ]);
    });
  });
});
