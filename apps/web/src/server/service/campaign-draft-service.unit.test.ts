import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createCampaign,
  duplicateCampaign,
  getCampaign,
  getCampaigns,
  updateCampaign,
} from "~/server/service/campaign-draft-service";
import { validateDomainFromEmail } from "~/server/service/domain-service";

const db = vi.hoisted(() => ({
  campaign: {
    count: vi.fn(),
    findMany: vi.fn(),
    findUnique: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
  },
  contactBook: { findUnique: vi.fn() },
}));
vi.mock("~/server/db", () => ({ db }));
vi.mock("~/server/service/campaign-service", () => ({
  guardHoldFor: () => null,
}));
vi.mock("~/server/service/domain-service", () => ({
  validateDomainFromEmail: vi.fn(async () => ({ id: 3 })),
}));
vi.mock("~/server/service/guard-service", () => ({
  reviewHoldFor: () => null,
}));
vi.mock("~/server/service/storage-service", () => ({
  isStorageConfigured: () => true,
}));

const draft = {
  id: "campaign",
  teamId: 1,
  domainId: 2,
  name: "Monthly",
  from: "news@example.com",
  subject: "News",
  contactBookId: "book",
  html: "<p>Previous</p>",
  status: "SENT",
  sent: 50,
};

describe("campaign drafts", () => {
  beforeEach(() => {
    db.campaign.findUnique.mockImplementation(({ where }) =>
      where.id === draft.id && where.teamId === draft.teamId ? draft : null,
    );
  });

  it("does not read, change or copy another team's campaign", async () => {
    const error = { code: "NOT_FOUND", message: "Campaign not found" };
    await expect(getCampaign(2, draft.id)).rejects.toMatchObject(error);
    await expect(
      updateCampaign(2, { campaignId: draft.id, content: "invalid" }),
    ).rejects.toMatchObject(error);
    await expect(duplicateCampaign(2, draft.id)).rejects.toMatchObject(error);
    expect(db.campaign.create).not.toHaveBeenCalled();
    expect(db.campaign.update).not.toHaveBeenCalled();
    expect(db.contactBook.findUnique).not.toHaveBeenCalled();
  });

  it("scopes the contact book and includes editor metadata", async () => {
    db.contactBook.findUnique.mockResolvedValue(null);
    await expect(getCampaign(1, draft.id)).resolves.toEqual({
      ...draft,
      contactBook: null,
      imageUploadSupported: true,
      guardHold: null,
    });
    expect(db.contactBook.findUnique).toHaveBeenCalledWith({
      where: { id: "book", teamId: 1 },
    });
  });

  it("uses the same filters for the page and the count", async () => {
    db.campaign.count.mockResolvedValue(31);
    db.campaign.findMany.mockResolvedValue([draft]);
    await expect(
      getCampaigns(1, {
        domainId: 2,
        search: "new",
        status: "SENT",
        page: 2,
      }),
    ).resolves.toEqual({ campaigns: [draft], totalPage: 2 });
    const where = {
      teamId: 1,
      domainId: 2,
      status: "SENT",
      OR: [
        { name: { contains: "new", mode: "insensitive" } },
        { subject: { contains: "new", mode: "insensitive" } },
      ],
    };
    expect(db.campaign.count).toHaveBeenCalledWith({ where });
    expect(db.campaign.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where, skip: 30, take: 30 }),
    );
  });

  it("only takes the domain validated for this team when creating a draft", async () => {
    await createCampaign(1, draft);
    expect(validateDomainFromEmail).toHaveBeenCalledWith(draft.from, 1);
    expect(db.campaign.create).toHaveBeenCalledWith({
      data: {
        teamId: 1,
        domainId: 3,
        name: draft.name,
        subject: draft.subject,
        from: draft.from,
      },
    });
  });

  it("renders editor content ahead of supplied HTML and revalidates a new sender", async () => {
    const content = JSON.stringify({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Changed" }] },
      ],
    });
    await updateCampaign(1, {
      campaignId: draft.id,
      content,
      html: "stale",
      from: "new@example.com",
    });
    expect(validateDomainFromEmail).toHaveBeenCalledWith("new@example.com", 1);
    expect(db.campaign.update).toHaveBeenCalledWith({
      where: { id: draft.id, teamId: 1 },
      data: expect.objectContaining({
        content,
        html: expect.stringContaining("Changed"),
        domainId: 3,
      }),
    });
  });

  it("saves raw HTML unchanged when there is no editor content in the update", async () => {
    await updateCampaign(1, { campaignId: draft.id, html: "" });
    expect(db.campaign.update).toHaveBeenCalledWith({
      where: { id: draft.id, teamId: 1 },
      data: expect.objectContaining({ html: "" }),
    });
  });

  it("prevents moving a live cursor to another contact book", async () => {
    db.contactBook.findUnique.mockResolvedValue({ id: "other_book" });
    db.campaign.update.mockRejectedValueOnce(
      Object.assign(new Error("No matching campaign"), { code: "P2025" }),
    );
    await expect(
      updateCampaign(1, { campaignId: draft.id, contactBookId: "other_book" }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(db.campaign.update).toHaveBeenCalledWith({
      where: {
        id: draft.id,
        teamId: 1,
        OR: [
          { contactBookId: "other_book" },
          { status: { in: ["DRAFT", "SCHEDULED"] }, lastCursor: null },
        ],
      },
      data: expect.objectContaining({ contactBookId: "other_book" }),
    });
  });

  it("copies the draft fields without sending state", async () => {
    await duplicateCampaign(1, draft.id);
    const data = db.campaign.create.mock.calls[0]?.[0].data;
    expect(data).toMatchObject({
      name: "Monthly (Copy)",
      teamId: 1,
      domainId: 2,
      contactBookId: "book",
      html: draft.html,
    });
    expect(data).not.toHaveProperty("sent");
    expect(data).not.toHaveProperty("status");
  });
});
