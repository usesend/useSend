import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DomainStatus, type Domain } from "@prisma/client";

const { mockEnv, mockLoggerError, mockBuildDnsRecords } = vi.hoisted(() => ({
  mockEnv: { DODOMAIN_SECRET_KEY: "dd_sk_test_key" as string | undefined },
  mockLoggerError: vi.fn(),
  mockBuildDnsRecords: vi.fn(),
}));

vi.mock("~/env", () => ({ env: mockEnv }));

vi.mock("~/server/logger/log", () => ({
  logger: { error: mockLoggerError },
}));

vi.mock("~/server/service/domain-service", () => ({
  buildDnsRecords: mockBuildDnsRecords,
}));

import {
  buildDodomainSessionBody,
  createDodomainSession,
  DodomainError,
  isDodomainConfigured,
} from "~/server/service/dodomain-service";

function createDomain(overrides: Partial<Domain> = {}): Domain {
  return {
    id: 42,
    name: "example.com",
    teamId: 7,
    status: DomainStatus.PENDING,
    region: "us-east-1",
    clickTracking: false,
    openTracking: false,
    publicKey: "public-key",
    dkimSelector: "usesend",
    dkimStatus: DomainStatus.NOT_STARTED,
    spfDetails: DomainStatus.NOT_STARTED,
    dmarcAdded: false,
    errorMessage: null,
    subdomain: null,
    sesTenantId: null,
    isVerifying: false,
    createdAt: new Date("2026-03-01T00:00:00.000Z"),
    updatedAt: new Date("2026-03-01T00:00:00.000Z"),
    ...overrides,
  };
}

function dnsRecords(suffix = "") {
  return [
    {
      type: "MX",
      name: `mail${suffix}`,
      value: "feedback-smtp.us-east-1.amazonses.com",
      ttl: "Auto",
      priority: "10",
      status: DomainStatus.NOT_STARTED,
    },
    {
      type: "TXT",
      name: `usesend._domainkey${suffix}`,
      value: "p=public-key",
      ttl: "Auto",
      status: DomainStatus.NOT_STARTED,
    },
    {
      type: "TXT",
      name: `mail${suffix}`,
      value: "v=spf1 include:amazonses.com ~all",
      ttl: "Auto",
      status: DomainStatus.NOT_STARTED,
    },
    {
      type: "TXT",
      name: "_dmarc",
      value: "v=DMARC1; p=none;",
      ttl: "Auto",
      status: DomainStatus.NOT_STARTED,
      recommended: true,
    },
  ];
}

const returnUrl = "https://app.example.com/domains/42?dodomain=returned";

describe("dodomain-service", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    mockEnv.DODOMAIN_SECRET_KEY = "dd_sk_test_key";
    mockLoggerError.mockReset();
    mockBuildDnsRecords.mockReset();
    mockBuildDnsRecords.mockReturnValue(dnsRecords());
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("isDodomainConfigured", () => {
    it("is false without a key", () => {
      mockEnv.DODOMAIN_SECRET_KEY = undefined;
      expect(isDodomainConfigured()).toBe(false);
    });

    it("is true with a key", () => {
      expect(isDodomainConfigured()).toBe(true);
    });
  });

  describe("buildDodomainSessionBody", () => {
    it("sends MX, DKIM and SPF but not the optional DMARC record", () => {
      const body = buildDodomainSessionBody(createDomain(), returnUrl);

      expect(body).toEqual({
        domain: "example.com",
        returnUrl,
        records: [
          {
            type: "MX",
            host: "mail",
            value: "feedback-smtp.us-east-1.amazonses.com",
            priority: 10,
          },
          { type: "TXT", host: "usesend._domainkey", value: "p=public-key" },
          {
            type: "TXT",
            host: "mail",
            value: "v=spf1 include:amazonses.com ~all",
          },
        ],
      });
    });

    it("uses the registrable domain with relative hosts for a subdomain sender", () => {
      mockBuildDnsRecords.mockReturnValue(dnsRecords(".send"));

      const body = buildDodomainSessionBody(
        createDomain({ name: "send.example.com", subdomain: "send" }),
        returnUrl,
      );

      expect(body.domain).toBe("example.com");
      expect(body.records.map((record) => record.host)).toEqual([
        "mail.send",
        "usesend._domainkey.send",
        "mail.send",
      ]);
    });

    it("sends the MX priority as a number", () => {
      const body = buildDodomainSessionBody(createDomain(), returnUrl);
      const mx = body.records.find((record) => record.type === "MX");

      expect(mx?.priority).toBe(10);
    });
  });

  describe("createDodomainSession", () => {
    it("posts the session with the bearer key and returns the connect URL", async () => {
      fetchMock.mockResolvedValue(
        new Response(
          JSON.stringify({ connectUrl: "https://app.dodomain.io/connect/abc" }),
          { status: 201 },
        ),
      );

      const result = await createDodomainSession(createDomain(), returnUrl);

      expect(result).toEqual({
        connectUrl: "https://app.dodomain.io/connect/abc",
      });
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe("https://app.dodomain.io/api/v1/sessions");
      expect(init.method).toBe("POST");
      expect(init.headers.Authorization).toBe("Bearer dd_sk_test_key");
      expect(JSON.parse(init.body)).toMatchObject({
        domain: "example.com",
        returnUrl,
      });
    });

    it("does not call out when no key is set", async () => {
      mockEnv.DODOMAIN_SECRET_KEY = undefined;

      await expect(
        createDodomainSession(createDomain(), returnUrl),
      ).rejects.toMatchObject({ code: "NOT_CONFIGURED" });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
      [402, "QUOTA"],
      [429, "RATE_LIMITED"],
      [401, "FAILED"],
      [403, "FAILED"],
      [500, "FAILED"],
    ])("maps a %i answer to %s", async (status, code) => {
      fetchMock.mockResolvedValue(
        new Response(
          JSON.stringify({ error: "some_code", message: "upstream text" }),
          { status },
        ),
      );

      const error = await createDodomainSession(
        createDomain(),
        returnUrl,
      ).catch((e) => e);

      expect(error).toBeInstanceOf(DodomainError);
      expect(error.code).toBe(code);
      expect(error.message).not.toContain("upstream text");
    });

    it("turns a network failure into a plain error", async () => {
      fetchMock.mockRejectedValue(new TypeError("fetch failed"));

      await expect(
        createDodomainSession(createDomain(), returnUrl),
      ).rejects.toMatchObject({ code: "FAILED" });
    });

    it("refuses a connect URL that is not on the doDomain origin", async () => {
      fetchMock.mockResolvedValue(
        new Response(
          JSON.stringify({ connectUrl: "https://other.example/connect/abc" }),
          { status: 201 },
        ),
      );

      await expect(
        createDodomainSession(createDomain(), returnUrl),
      ).rejects.toMatchObject({ code: "FAILED" });
    });

    it("refuses a malformed connect URL", async () => {
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ connectUrl: "not a url" }), {
          status: 201,
        }),
      );

      await expect(
        createDodomainSession(createDomain(), returnUrl),
      ).rejects.toMatchObject({ code: "FAILED" });
    });

    it("never logs or returns the secret key", async () => {
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ error: "unauthorized" }), {
          status: 401,
        }),
      );

      const error = await createDodomainSession(
        createDomain(),
        returnUrl,
      ).catch((e) => e);

      expect(error.message).not.toContain("dd_sk_test_key");
      expect(JSON.stringify(mockLoggerError.mock.calls)).not.toContain(
        "dd_sk_test_key",
      );
    });
  });
});
