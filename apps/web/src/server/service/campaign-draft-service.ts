import type { CampaignStatus, Prisma } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import { CAMPAIGN_AUDIENCE_LOCKED } from "~/lib/constants/campaign";
import { db } from "~/server/db";
import {
  guardHoldFor,
  lockCampaignAudience,
} from "~/server/service/campaign-service";
import { validateDomainFromEmail } from "~/server/service/domain-service";
import {
  duplicateEmailContent,
  renderEmailContent,
} from "~/server/service/email-render-service";
import { reviewHoldFor } from "~/server/service/guard-service";
import { isStorageConfigured } from "~/server/service/storage-service";

export async function getCampaigns(
  teamId: number,
  {
    page = 1,
    status,
    search,
    domainId,
  }: {
    page?: number;
    status?: CampaignStatus | null;
    search?: string | null;
    domainId?: number | null;
  },
) {
  const limit = 30;
  const where: Prisma.CampaignWhereInput = { teamId };
  if (domainId) where.domainId = domainId;
  if (status) where.status = status;
  if (search) {
    where.OR = [
      { name: { contains: search, mode: "insensitive" } },
      { subject: { contains: search, mode: "insensitive" } },
    ];
  }

  const [count, campaigns] = await Promise.all([
    db.campaign.count({ where }),
    db.campaign.findMany({
      where,
      select: {
        id: true,
        name: true,
        from: true,
        subject: true,
        createdAt: true,
        updatedAt: true,
        status: true,
        scheduledAt: true,
        total: true,
        sent: true,
        delivered: true,
        unsubscribed: true,
      },
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * limit,
      take: limit,
    }),
  ]);
  return { campaigns, totalPage: Math.ceil(count / limit) };
}

async function requireCampaign(teamId: number, campaignId: string) {
  const campaign = await db.campaign.findUnique({
    where: { id: campaignId, teamId },
  });
  if (!campaign) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Campaign not found" });
  }
  return campaign;
}

async function canChangeAudience(
  client: Pick<Prisma.TransactionClient, "email">,
  campaignId: string,
  status: CampaignStatus,
) {
  if (status !== "SCHEDULED") return status === "DRAFT";
  // The first email exists before the batch saves its cursor or SES reports sent.
  return !(await client.email.findFirst({
    where: { campaignId },
    select: { id: true },
  }));
}

export async function getCampaign(teamId: number, campaignId: string) {
  const campaign = await requireCampaign(teamId, campaignId);
  const guardHold = await guardHoldFor(campaign);
  const contactBook = campaign.contactBookId
    ? await db.contactBook.findUnique({
        where: { id: campaign.contactBookId, teamId },
      })
    : null;
  return {
    ...campaign,
    canChangeAudience: await canChangeAudience(db, campaignId, campaign.status),
    contactBook,
    imageUploadSupported: isStorageConfigured(),
    guardHold,
  };
}

export async function createCampaign(
  teamId: number,
  { name, from, subject }: { name: string; from: string; subject: string },
) {
  const domain = await validateDomainFromEmail(from, teamId);
  return db.campaign.create({
    data: { name, from, subject, teamId, domainId: domain.id },
  });
}

type CampaignChanges = {
  name?: string;
  from?: string;
  subject?: string;
  previewText?: string | null;
  content?: string;
  html?: string;
  contactBookId?: string;
  replyTo?: string[];
};

// tRPC checks ownership before parsing changes. Bind the write to that same ID.
export async function prepareCampaignUpdate(
  teamId: number,
  campaignId: string,
) {
  const campaign = await requireCampaign(teamId, campaignId);
  return (changes: CampaignChanges) =>
    saveCampaignChanges(teamId, campaignId, campaign.domainId, changes);
}

export async function updateCampaign(
  teamId: number,
  input: CampaignChanges & { campaignId: string },
) {
  const update = await prepareCampaignUpdate(teamId, input.campaignId);
  return update(input);
}

async function saveCampaignChanges(
  teamId: number,
  campaignId: string,
  currentDomainId: number,
  input: CampaignChanges,
) {
  const { name, from, subject, previewText, content, contactBookId, replyTo } =
    input;
  if (contactBookId !== undefined) {
    const contactBook = await db.contactBook.findUnique({
      where: { id: contactBookId, teamId },
    });
    if (!contactBook) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Contact book not found",
      });
    }
  }
  const domainId = from
    ? (await validateDomainFromEmail(from, teamId)).id
    : currentDomainId;
  const html = content ? await renderEmailContent(content) : input.html;
  const data = {
    name,
    from,
    subject,
    previewText,
    content,
    html,
    contactBookId,
    replyTo,
    domainId,
  };
  const where = { id: campaignId, teamId };

  // Changing what a sending campaign says sends it back for the Guard's
  // check (new teams only; never clears a hold that's still waiting).
  const changesContent = [
    content,
    html,
    subject,
    from,
    previewText,
    replyTo,
  ].some((value) => value !== undefined);
  const reviewHoldUntil = changesContent ? await reviewHoldFor(teamId) : null;
  if (!reviewHoldUntil && contactBookId === undefined) {
    return db.campaign.update({ where, data });
  }

  // Under the Team row lock the Guard's approval takes, decide from the
  // campaign's current state, so an approval can't slip in between.
  return db.$transaction(async (tx) => {
    if (reviewHoldUntil) {
      await tx.$queryRaw`SELECT id FROM "Team" WHERE id = ${teamId} FOR UPDATE`;
    }
    const current =
      contactBookId === undefined
        ? await tx.campaign.findUnique({
            where,
            select: { status: true, contactBookId: true },
          })
        : await lockCampaignAudience(tx, teamId, campaignId);
    if (!current) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Campaign not found" });
    }
    const switchingBooks =
      contactBookId !== undefined && contactBookId !== current.contactBookId;
    if (
      switchingBooks &&
      !(await canChangeAudience(tx, campaignId, current.status))
    ) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: CAMPAIGN_AUDIENCE_LOCKED,
      });
    }
    const sending =
      current.status === "SCHEDULED" || current.status === "RUNNING";
    return tx.campaign.update({
      where,
      data: {
        ...data,
        ...(switchingBooks ? { lastCursor: null, lastSentAt: null } : {}),
        ...(sending && reviewHoldUntil ? { reviewHoldUntil } : {}),
      },
    });
  });
}

export async function duplicateCampaign(teamId: number, campaignId: string) {
  const campaign = await requireCampaign(teamId, campaignId);
  return db.campaign.create({
    data: {
      name: `${campaign.name} (Copy)`,
      from: campaign.from,
      replyTo: campaign.replyTo,
      cc: campaign.cc,
      bcc: campaign.bcc,
      subject: campaign.subject,
      previewText: campaign.previewText,
      content: duplicateEmailContent(campaign.content),
      html: campaign.html,
      teamId,
      domainId: campaign.domainId,
      contactBookId: campaign.contactBookId,
    },
  });
}
