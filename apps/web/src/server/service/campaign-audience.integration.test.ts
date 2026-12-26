import type { Job, Processor } from "bullmq";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "~/server/db";
import {
  getCampaign,
  updateCampaign,
} from "~/server/service/campaign-draft-service";
import {
  pauseCampaign,
  scheduleCampaign,
} from "~/server/service/campaign-service";
import { createTeam } from "~/test/factories/core";
import {
  closeIntegrationConnections,
  integrationEnabled,
  resetDatabase,
} from "~/test/integration/helpers";

const { worker, queueEmail, checkSuppressions } = vi.hoisted(() => ({
  worker: {} as { run: Processor },
  queueEmail: vi.fn(),
  checkSuppressions: vi.fn(async () => ({})),
}));
vi.mock("bullmq", () => ({
  Queue: class {
    getJob = vi.fn();
  },
  Worker: class {
    on = vi.fn();
    constructor(name: string, handler: Processor) {
      if (name === "campaign-batch") worker.run = handler;
    }
  },
}));
vi.mock("~/server/service/email-queue-service", () => ({
  EmailQueueService: { queueEmail },
}));
vi.mock("~/server/service/suppression-service", () => ({
  SuppressionService: { checkMultipleEmails: checkSuppressions },
}));

async function setup() {
  const { id: teamId } = await createTeam({
    name: "News",
    createdAt: new Date(0),
  });
  const domain = await db.domain.create({
    data: { teamId, name: "example.com", publicKey: "test" },
  });
  await db.contactBook.createMany({
    data: ["a", "b"].map((id) => ({ teamId, id, name: id, properties: {} })),
  });
  await db.contact.createMany({
    data: ["a1", "a2", "b1"].map((id) => ({
      id,
      contactBookId: id.slice(0, 1),
      email: id === "a2" ? "second@example.com" : "shared@example.com",
      subscribed: true,
      properties: {},
    })),
  });
  const { id: campaignId } = await db.campaign.create({
    data: {
      teamId,
      domainId: domain.id,
      contactBookId: "a",
      name: "News",
      from: "news@example.com",
      subject: "News",
      html: '<a href="{{usesend_unsubscribe_url}}">Unsubscribe</a>',
    },
  });
  const data = { teamId, campaignId };
  await scheduleCampaign(data);
  return { data, runBatch: () => worker.run({ data } as Job) };
}

const describeIntegration = integrationEnabled ? describe : describe.skip;
describeIntegration("campaign audience changes", () => {
  beforeEach(resetDatabase);
  afterAll(closeIntegrationConnections);

  it("rejects switching books after the first email, before the worker saves its cursor", async () => {
    const { data, runBatch } = await setup();
    const { teamId, campaignId } = data;
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    queueEmail.mockResolvedValueOnce(gate);
    const batch = runBatch();
    try {
      await vi.waitFor(() => expect(queueEmail).toHaveBeenCalledOnce());
      await pauseCampaign(data);
      await scheduleCampaign(data);
      expect(await getCampaign(teamId, campaignId)).toMatchObject({
        status: "SCHEDULED",
        lastCursor: null,
        sent: 0,
      });
      await expect(
        updateCampaign(teamId, { campaignId, contactBookId: "b" }),
      ).rejects.toMatchObject({
        code: "BAD_REQUEST",
        message: expect.stringContaining("Duplicate the campaign"),
      });
      expect((await getCampaign(teamId, campaignId)).canChangeAudience).toBe(
        false,
      );
    } finally {
      resume();
      await batch;
    }
    await runBatch();
    expect(await getCampaign(teamId, campaignId)).toMatchObject({
      status: "SENT",
      contactBookId: "a",
      lastCursor: "a2",
    });
    expect(queueEmail).toHaveBeenCalledTimes(2);
    expect(
      await db.email.count({
        where: { campaignId, to: { has: "shared@example.com" } },
      }),
    ).toBe(1);
  });

  it("discards progress from a failed batch with no emails when switching books", async () => {
    const { data, runBatch } = await setup();
    const { teamId, campaignId } = data;
    await db.campaign.update({
      where: { id: campaignId },
      data: { lastCursor: "z", lastSentAt: new Date() },
    });
    const updated = await updateCampaign(teamId, {
      campaignId,
      contactBookId: "b",
    });
    expect(updated).toMatchObject({ lastCursor: null, lastSentAt: null });
    await runBatch();
    expect(queueEmail).toHaveBeenCalledOnce();
  });

  it("stops the old worker if the audience changes before the first insert", async () => {
    const { data, runBatch } = await setup();
    const { teamId, campaignId } = data;
    checkSuppressions.mockImplementationOnce(async () => {
      await pauseCampaign(data);
      await scheduleCampaign(data);
      await updateCampaign(teamId, { campaignId, contactBookId: "b" });
      return {};
    });
    await runBatch();
    expect(await db.email.count({ where: { campaignId } })).toBe(0);
    await runBatch();
    expect(queueEmail).toHaveBeenCalledOnce();
    expect(await db.email.findFirst({ where: { campaignId } })).toMatchObject({
      contactId: "b1",
    });
  });
});
