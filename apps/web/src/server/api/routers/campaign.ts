import { CampaignStatus, Prisma } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import { EmailRenderer } from "@usesend/email-editor/src/renderer";
import { z } from "zod";
import { env } from "~/env";
import {
  teamProcedure,
  createTRPCRouter,
  campaignProcedure,
  publicProcedure,
} from "~/server/api/trpc";
import { logger } from "~/server/logger/log";
import { nanoid } from "~/server/nanoid";
import * as campaignService from "~/server/service/campaign-service";
import * as contactSegmentService from "~/server/service/contact-segment-service";
import { countAudience } from "~/server/service/contact-segment-filter";
import { previewSegment } from "~/server/service/segment-preview";
import { validateDomainFromEmail } from "~/server/service/domain-service";
import {
  getDocumentUploadUrl,
  isStorageConfigured,
} from "~/server/service/storage-service";
import { reviewHoldFor } from "~/server/service/guard-service";

const statuses = Object.values(CampaignStatus) as [CampaignStatus];

export const campaignRouter = createTRPCRouter({
  getCampaigns: teamProcedure
    .input(
      z.object({
        page: z.number().optional(),
        status: z.enum(statuses).optional().nullable(),
        search: z.string().optional().nullable(),
      }),
    )
    .query(async ({ ctx: { db, team }, input }) => {
      const page = input.page || 1;
      const limit = 30;
      const offset = (page - 1) * limit;

      const whereConditions: Prisma.CampaignFindManyArgs["where"] = {
        teamId: team.id,
      };

      if (input.status) {
        whereConditions.status = input.status;
      }

      if (input.search) {
        whereConditions.OR = [
          {
            name: {
              contains: input.search,
              mode: "insensitive",
            },
          },
          {
            subject: {
              contains: input.search,
              mode: "insensitive",
            },
          },
        ];
      }

      const countP = db.campaign.count({ where: whereConditions });

      const campaignsP = db.campaign.findMany({
        where: whereConditions,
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
        orderBy: {
          createdAt: "desc",
        },
        skip: offset,
        take: limit,
      });

      const [campaigns, count] = await Promise.all([campaignsP, countP]);

      return { campaigns, totalPage: Math.ceil(count / limit) };
    }),

  createCampaign: teamProcedure
    .input(
      z.object({
        name: z.string(),
        from: z.string(),
        subject: z.string(),
      }),
    )
    .mutation(async ({ ctx: { db, team }, input }) => {
      const domain = await validateDomainFromEmail(input.from, team.id);

      const campaign = await db.campaign.create({
        data: {
          ...input,
          teamId: team.id,
          domainId: domain.id,
        },
      });

      return campaign;
    }),

  updateCampaign: campaignProcedure
    .input(
      z.object({
        name: z.string().optional(),
        from: z.string().optional(),
        subject: z.string().optional(),
        previewText: z.string().optional(),
        content: z.string().optional(),
        html: z.string().optional(),
        contactBookId: z.string().min(1).optional(),
        contactSegmentId: z.string().min(1).nullable().optional(),
        replyTo: z.string().array().optional(),
      }),
    )
    .mutation(async ({ ctx: { db, team, campaign: campaignOld }, input }) => {
      const { html: htmlInput, campaignId, ...data } = input;
      const changesAudience =
        data.contactBookId !== undefined || data.contactSegmentId !== undefined;
      if (
        changesAudience &&
        (campaignOld.status !== "DRAFT" || campaignOld.isApi)
      ) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Only dashboard drafts can change audience.",
        });
      }
      // Reject a stale edit that raced scheduling or another audience edit.
      const where: Prisma.CampaignWhereUniqueInput = changesAudience
        ? {
            id: campaignId,
            status: "DRAFT",
            contactBookId: campaignOld.contactBookId,
            segmentBookId: campaignOld.segmentBookId,
            contactSegmentId: campaignOld.contactSegmentId,
          }
        : { id: campaignId };
      const nextContactBookId =
        data.contactBookId ??
        campaignOld.segmentBookId ??
        campaignOld.contactBookId;
      const nextContactSegmentId =
        data.contactSegmentId !== undefined
          ? data.contactSegmentId
          : campaignOld.contactSegmentId;

      if (changesAudience && nextContactBookId) {
        const contactBook = await db.contactBook.findUnique({
          where: { id: nextContactBookId, teamId: team.id },
        });

        if (!contactBook) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "Contact book not found",
          });
        }
      }

      if (changesAudience && nextContactSegmentId) {
        if (!nextContactBookId) {
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: "A segment requires a contact book",
          });
        }

        await contactSegmentService.getSegmentForContactBook(
          nextContactSegmentId,
          nextContactBookId,
        );
      }

      let domainId = campaignOld.domainId;
      if (data.from) {
        const domain = await validateDomainFromEmail(data.from, team.id);
        domainId = domain.id;
      }

      let htmlToSave: string | undefined;

      if (data.content) {
        const jsonContent = data.content ? JSON.parse(data.content) : null;

        const renderer = new EmailRenderer(jsonContent);
        htmlToSave = await renderer.render();
      } else if (typeof htmlInput === "string") {
        htmlToSave = htmlInput;
      }

      const campaignUpdateData: Prisma.CampaignUpdateInput = {
        ...data,
        ...(changesAudience && {
          contactBookId: nextContactSegmentId ? null : nextContactBookId,
          segmentBookId: nextContactSegmentId ? nextContactBookId : null,
        }),
        domainId,
      };

      if (htmlToSave !== undefined) {
        campaignUpdateData.html = htmlToSave;
      }

      // Changing what a sending campaign says sends it back for the Guard's
      // check (new teams only; never clears a hold that's still waiting).
      const changesContent =
        data.content !== undefined ||
        htmlToSave !== undefined ||
        data.subject !== undefined ||
        data.from !== undefined ||
        data.previewText !== undefined ||
        data.replyTo !== undefined;
      const reviewHoldUntil = changesContent
        ? await reviewHoldFor(team.id)
        : null;

      if (!reviewHoldUntil) {
        return db.campaign.update({
          where,
          data: campaignUpdateData,
        });
      }

      // Under the Team row lock the Guard's approval takes, decide from the
      // campaign's current state, so an approval can't slip in between.
      return db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM "Team" WHERE id = ${team.id} FOR UPDATE`;
        const current = await tx.campaign.findUnique({
          where: { id: campaignId },
          select: { status: true },
        });
        const sending =
          current?.status === "SCHEDULED" || current?.status === "RUNNING";
        return tx.campaign.update({
          where,
          data: sending
            ? { ...campaignUpdateData, reviewHoldUntil }
            : campaignUpdateData,
        });
      });
    }),

  deleteCampaign: campaignProcedure.mutation(
    async ({ ctx: { team }, input }) => {
      return await campaignService.deleteCampaign(input.campaignId, team.id);
    },
  ),

  getCampaign: campaignProcedure.query(async ({ ctx: { db, team }, input }) => {
    const campaign = await db.campaign.findUnique({
      where: { id: input.campaignId, teamId: team.id },
    });

    if (!campaign) {
      throw new TRPCError({
        code: "BAD_REQUEST",
        message: "Campaign not found",
      });
    }

    const imageUploadSupported = isStorageConfigured();
    const guardHold = await campaignService.guardHoldFor(campaign);

    const contactBookId = campaign.segmentBookId ?? campaign.contactBookId;
    if (contactBookId) {
      const contactBook = await db.contactBook.findUnique({
        where: { id: contactBookId, teamId: team.id },
      });
      // Keep the editor accessible when a draft's segment has been deleted.
      const contactSegment = await contactSegmentService
        .getCampaignSegment(campaign)
        .catch((error) => {
          if (error instanceof TRPCError && error.code === "NOT_FOUND")
            return null;
          throw error;
        });
      return {
        ...campaign,
        contactBookId,
        contactBook,
        contactSegment,
        imageUploadSupported,
        guardHold,
      };
    }
    return {
      ...campaign,
      contactBook: null,
      contactSegment: null,
      imageUploadSupported,
      guardHold,
    };
  }),

  getCampaignAudience: campaignProcedure.query(
    async ({ ctx: { campaign } }) => {
      if (!campaign.contactBookId && !campaign.segmentBookId) {
        return { count: 0 };
      }
      if (campaign.status !== "DRAFT") {
        return { count: campaign.total };
      }
      const { contactWhere, segment } =
        await campaignService.getCampaignAudienceContext(campaign);
      return {
        count:
          segment && campaign.segmentBookId
            ? await previewSegment(
                campaign.teamId,
                campaign.segmentBookId,
                segment.filters,
              )
            : await countAudience(contactWhere),
      };
    },
  ),

  latestEmails: campaignProcedure.query(
    async ({ ctx: { db, team, campaign } }) => {
      const emails = await db.email.findMany({
        where: {
          teamId: team.id,
          campaignId: campaign.id,
        },
        orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }],
        take: 10,
        select: {
          id: true,
          subject: true,
          to: true,
          latestStatus: true,
          createdAt: true,
          updatedAt: true,
          scheduledAt: true,
        },
      });

      return emails;
    },
  ),

  reSubscribeContact: publicProcedure
    .input(
      z.object({
        id: z.string(),
        hash: z.string(),
      }),
    )
    .mutation(async ({ input }) => {
      await campaignService.subscribeContact(input.id, input.hash);
    }),

  duplicateCampaign: campaignProcedure.mutation(
    async ({ ctx: { db, team, campaign } }) => {
      const newCampaign = await db.campaign.create({
        data: {
          name: `${campaign.name} (Copy)`,
          from: campaign.from,
          replyTo: campaign.replyTo,
          cc: campaign.cc,
          bcc: campaign.bcc,
          subject: campaign.subject,
          previewText: campaign.previewText,
          content: campaign.content,
          html: campaign.html,
          teamId: team.id,
          domainId: campaign.domainId,
          contactBookId: campaign.contactBookId,
          segmentBookId: campaign.segmentBookId,
          contactSegmentId: campaign.contactSegmentId,
        },
      });

      return newCampaign;
    },
  ),

  scheduleCampaign: campaignProcedure
    .input(
      z.object({
        campaignId: z.string(),
        expectedAudience: z.object({
          contactBookId: z.string().nullable(),
          contactSegmentId: z.string().nullable(),
        }),
        scheduledAt: z.union([z.string().datetime(), z.date()]).optional(),
        batchSize: z.number().min(1).max(100_000).optional(),
      }),
    )
    .mutation(async ({ ctx: { team }, input }) => {
      await campaignService.scheduleCampaign({
        campaignId: input.campaignId,
        teamId: team.id,
        expectedAudience: input.expectedAudience,
        scheduledAt: input.scheduledAt,
        batchSize: input.batchSize,
      });
      return { ok: true };
    }),

  pauseCampaign: campaignProcedure.mutation(async ({ ctx: { campaign } }) => {
    await campaignService.pauseCampaign({
      campaignId: campaign.id,
      teamId: campaign.teamId,
    });
    return { ok: true };
  }),

  resumeCampaign: campaignProcedure.mutation(async ({ ctx: { campaign } }) => {
    await campaignService.resumeCampaign({
      campaignId: campaign.id,
      teamId: campaign.teamId,
    });
    return { ok: true };
  }),

  generateImagePresignedUrl: campaignProcedure
    .input(
      z.object({
        name: z.string(),
        type: z.string(),
      }),
    )
    .mutation(async ({ ctx: { team }, input }) => {
      const extension = input.name.split(".").pop();
      const randomName = `${nanoid()}.${extension}`;

      const url = await getDocumentUploadUrl(
        `${team.id}/${randomName}`,
        input.type,
      );

      const imageUrl = `${env.S3_COMPATIBLE_PUBLIC_URL}/${team.id}/${randomName}`;

      return { uploadUrl: url, imageUrl };
    }),
});
