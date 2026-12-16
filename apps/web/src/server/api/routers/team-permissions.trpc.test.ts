import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCallerFactory, createTRPCRouter } from "~/server/api/trpc";
import { apiRouter } from "./api";
import { domainRouter } from "./domain";
import { webhookRouter } from "./webhook";

const { db, keys, domains, hooks, sendEmail } = vi.hoisted(() => ({
  db: {
    teamUser: { findFirst: vi.fn() },
    apiKey: { findMany: vi.fn(), findUnique: vi.fn() },
    domain: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
  },
  keys: { addApiKey: vi.fn(), updateApiKey: vi.fn(), deleteApiKey: vi.fn() },
  domains: {
    getDomains: vi.fn(),
    getDomain: vi.fn(),
    createDomain: vi.fn(),
    updateDomain: vi.fn(),
    deleteDomain: vi.fn(),
  },
  hooks: {
    listWebhooks: vi.fn(),
    getWebhook: vi.fn(),
    listWebhookCalls: vi.fn(),
    getWebhookCall: vi.fn(),
    createWebhook: vi.fn(),
    updateWebhook: vi.fn(),
    setWebhookStatus: vi.fn(),
    deleteWebhook: vi.fn(),
    testWebhook: vi.fn(),
    retryCall: vi.fn(),
  },
  sendEmail: vi.fn(),
}));

vi.mock("~/server/db", () => ({ db }));
vi.mock("~/server/auth", () => ({ getServerAuthSession: vi.fn() }));
vi.mock("~/server/service/api-service", () => keys);
vi.mock("~/server/service/domain-service", () => domains);
vi.mock("~/server/service/webhook-service", () => ({ WebhookService: hooks }));
vi.mock("~/server/service/email-service", () => ({ sendEmail }));
vi.mock("~/server/service/ses-settings-service", () => ({
  SesSettingsService: {},
}));

const createCaller = createCallerFactory(
  createTRPCRouter({
    apiKey: apiRouter,
    domain: domainRouter,
    webhook: webhookRouter,
  }),
);
function caller(role: "MEMBER" | "ADMIN") {
  db.teamUser.findFirst.mockResolvedValue({ role, team: { id: 10 } });
  return createCaller({
    db,
    headers: new Headers(),
    session: {
      user: { id: 42, email: "user@example.com", isWaitlisted: false },
    },
  } as any);
}

const domain = { id: 5, name: "example.com" };
const webhook = {
  id: "wh_1",
  url: "https://example.com/hook",
  secret: "fixture",
};

describe("team permissions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    db.domain.findUnique.mockResolvedValue(domain);
    db.domain.findFirst.mockResolvedValue(domain);
    db.apiKey.findUnique.mockResolvedValue({ id: 1 });
    hooks.listWebhooks.mockResolvedValue([webhook]);
    hooks.getWebhook.mockResolvedValue(webhook);
  });

  type Caller = ReturnType<typeof caller>;
  const mutations: [
    string,
    (c: Caller) => Promise<unknown>,
    ReturnType<typeof vi.fn>,
  ][] = [
    [
      "create key",
      (c) => c.apiKey.createToken({ name: "test", permission: "FULL" }),
      keys.addApiKey,
    ],
    [
      "edit key",
      (c) => c.apiKey.updateApiKey({ id: 1, name: "updated" }),
      keys.updateApiKey,
    ],
    ["delete key", (c) => c.apiKey.deleteApiKey({ id: 1 }), keys.deleteApiKey],
    [
      "create domain",
      (c) => c.domain.createDomain({ name: domain.name, region: "us-east-1" }),
      domains.createDomain,
    ],
    [
      "verify domain",
      (c) => c.domain.startVerification({ id: 5 }),
      db.domain.update,
    ],
    [
      "edit domain",
      (c) => c.domain.updateDomain({ id: 5, clickTracking: true }),
      domains.updateDomain,
    ],
    [
      "delete domain",
      (c) => c.domain.deleteDomain({ id: 5 }),
      domains.deleteDomain,
    ],
    [
      "create webhook",
      (c) => c.webhook.create({ url: webhook.url, eventTypes: [] }),
      hooks.createWebhook,
    ],
    [
      "edit webhook",
      (c) => c.webhook.update({ id: webhook.id, rotateSecret: true }),
      hooks.updateWebhook,
    ],
    [
      "pause webhook",
      (c) => c.webhook.setStatus({ id: webhook.id, status: "PAUSED" }),
      hooks.setWebhookStatus,
    ],
    [
      "delete webhook",
      (c) => c.webhook.delete({ id: webhook.id }),
      hooks.deleteWebhook,
    ],
    [
      "test webhook",
      (c) => c.webhook.test({ id: webhook.id }),
      hooks.testWebhook,
    ],
    [
      "retry webhook",
      (c) => c.webhook.retryCall({ id: "call_1" }),
      hooks.retryCall,
    ],
  ];

  it.each(mutations)("only admins can %s", async (_, run, effect) => {
    await expect(run(caller("MEMBER"))).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
    expect(effect).not.toHaveBeenCalled();
    await run(caller("ADMIN"));
    expect(effect).toHaveBeenCalledOnce();
  });

  it("still scopes admin lookups to the current team", async () => {
    db.apiKey.findUnique.mockResolvedValue(null);
    db.domain.findUnique.mockResolvedValue(null);
    const admin = caller("ADMIN");
    await expect(admin.apiKey.deleteApiKey({ id: 1 })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await expect(admin.domain.deleteDomain({ id: 5 })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(db.apiKey.findUnique).toHaveBeenCalledWith({
      where: { id: 1, teamId: 10 },
    });
    expect(db.domain.findUnique).toHaveBeenCalledWith({
      where: { id: 5, teamId: 10 },
    });
    expect(keys.deleteApiKey).not.toHaveBeenCalled();
    expect(domains.deleteDomain).not.toHaveBeenCalled();
  });

  it("keeps key, domain and call reads and domain test mail available to members", async () => {
    const member = caller("MEMBER");
    await member.apiKey.getApiKeys();
    await member.domain.domains();
    await member.domain.getDomain({ id: 5 });
    await member.domain.sendTestEmailFromDomain({ id: 5 });
    await member.webhook.listCalls({ webhookId: webhook.id });
    await member.webhook.getCall({ id: "call_1" });
    expect(db.apiKey.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { teamId: 10 } }),
    );
    expect(domains.getDomains).toHaveBeenCalledWith(10);
    expect(domains.getDomain).toHaveBeenCalledWith(5, 10);
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ teamId: 10, to: "user@example.com" }),
    );
    expect(hooks.listWebhookCalls).toHaveBeenCalledOnce();
    expect(hooks.getWebhookCall).toHaveBeenCalledWith({
      id: "call_1",
      teamId: 10,
    });
  });

  it("returns signing secrets only on admin detail reads", async () => {
    const member = caller("MEMBER");
    const summary = { id: webhook.id, url: webhook.url };
    expect(await member.webhook.list()).toStrictEqual([summary]);
    expect(await member.webhook.getById({ id: webhook.id })).toStrictEqual(
      summary,
    );
    const admin = caller("ADMIN");
    expect(await admin.webhook.list()).toStrictEqual([summary]);
    expect(await admin.webhook.getById({ id: webhook.id })).toStrictEqual(
      webhook,
    );
  });
});
