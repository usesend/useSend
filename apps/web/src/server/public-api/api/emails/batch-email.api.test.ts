import { describe, expect, it, vi } from "vitest";
import { getApp } from "~/server/public-api/hono";
import sendBatch from "~/server/public-api/api/emails/batch-email";

const send = vi.hoisted(() => vi.fn());
vi.mock("~/server/public-api/auth", () => ({
  getTeamFromToken: async () => ({
    id: 1,
    apiRateLimit: 20,
    apiKeyId: 11,
    apiKey: { domainId: null },
  }),
}));
vi.mock("~/server/redis", () => ({
  getRedis: () => ({
    incr: async () => 1,
    expire: async () => 1,
    ttl: async () => 1,
  }),
  redisKey: (key: string) => key,
}));
vi.mock("~/utils/common", () => ({ isSelfHosted: () => false }));
vi.mock("~/server/service/email-service", () => ({ sendBulkEmails: send }));
vi.mock("~/server/service/idempotency-service", () => ({
  IdempotencyService: {
    withIdempotency: ({ operation }: { operation: () => Promise<unknown> }) =>
      operation(),
  },
}));

const addresses = { from: "hello@example.com", to: "reader@example.com" };
function request(batch: unknown[]) {
  const app = getApp();
  sendBatch(app);
  return app.request("http://localhost/api/v1/emails/batch", {
    method: "POST",
    headers: {
      Authorization: "Bearer test-key",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(batch),
  });
}
describe("POST /v1/emails/batch", () => {
  it("allows template-only items alongside explicit bodies", async () => {
    send.mockResolvedValue([{ id: "first" }, { id: "second" }]);
    const response = await request([
      { ...addresses, templateId: "welcome" },
      { ...addresses, subject: "Hi", text: "Hello" },
    ]);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: [{ emailId: "first" }, { emailId: "second" }],
    });
    expect(send.mock.calls[0]?.[0][0]).toMatchObject({
      templateId: "welcome",
      teamId: 1,
      apiKeyId: 11,
    });
  });
  it("rejects an item without a template or body before sending anything", async () => {
    send.mockClear();
    const response = await request([
      { ...addresses, templateId: "welcome" },
      { ...addresses, subject: "Hi" },
    ]);
    expect(response.status).toBe(400);
    expect(send).not.toHaveBeenCalled();
  });
});
