import { CampaignStatus } from "@prisma/client";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  teamProcedure,
  createTRPCRouter,
  campaignProcedure,
  publicProcedure,
} from "~/server/api/trpc";
import { UnsendApiError } from "~/server/public-api/api-error";
import * as drafts from "~/server/service/campaign-draft-service";
import * as campaignService from "~/server/service/campaign-service";
import { getImageUploadUrl } from "~/server/service/storage-service";

const statuses = Object.values(CampaignStatus) as [CampaignStatus];
const byId = teamProcedure.input(z.object({ campaignId: z.string() }));

function handleCampaignError(error: unknown): never {
  if (
    error instanceof UnsendApiError &&
    (error.code === "BAD_REQUEST" ||
      error.code === "FORBIDDEN" ||
      error.code === "NOT_FOUND")
  ) {
    throw new TRPCError({ code: error.code, message: error.message });
  }
  throw error;
}

export const campaignRouter = createTRPCRouter({
  getCampaigns: teamProcedure
    .input(
      z.object({
        page: z.number().optional(),
        status: z.enum(statuses).optional().nullable(),
        search: z.string().optional().nullable(),
      }),
    )
    .query(({ ctx: { team }, input }) =>
      drafts.getCampaigns(team.id, { ...input, page: input.page || 1 }),
    ),

  createCampaign: teamProcedure
    .input(
      z.object({
        name: z.string(),
        from: z.string(),
        subject: z.string(),
      }),
    )
    .mutation(({ ctx: { team }, input }) =>
      drafts.createCampaign(team.id, input),
    ),

  updateCampaign: byId
    .use(async ({ ctx, input, next }) => {
      const updateCampaign = await drafts.prepareCampaignUpdate(
        ctx.team.id,
        input.campaignId,
      );
      return next({ ctx: { updateCampaign } });
    })
    .input(
      z.object({
        name: z.string().optional(),
        from: z.string().optional(),
        subject: z.string().optional(),
        previewText: z.string().nullish(),
        content: z.string().optional(),
        html: z.string().optional(),
        contactBookId: z.string().optional(),
        replyTo: z.string().array().optional(),
      }),
    )
    .mutation(({ ctx, input }) => ctx.updateCampaign(input)),

  deleteCampaign: campaignProcedure.mutation(async ({ ctx: { team }, input }) => {
    return await campaignService.deleteCampaign(input.campaignId, team.id);
  }),

  getCampaign: byId.query(({ ctx: { team }, input }) =>
    drafts.getCampaign(team.id, input.campaignId),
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

  duplicateCampaign: byId.mutation(({ ctx: { team }, input }) =>
    drafts.duplicateCampaign(team.id, input.campaignId),
  ),

  scheduleCampaign: campaignProcedure
    .input(
      z.object({
        campaignId: z.string(),
        scheduledAt: z
          .union([z.string().datetime(), z.date()])
          .refine(
            (value) => new Date(value).getTime() > Date.now(),
            "Choose a future date and time.",
          )
          .optional(),
        batchSize: z.number().min(1).max(100_000).optional(),
      }),
    )
    .mutation(async ({ ctx: { team }, input }) => {
      await campaignService
        .scheduleCampaign({
          campaignId: input.campaignId,
          teamId: team.id,
          scheduledAt: input.scheduledAt,
          batchSize: input.batchSize,
        })
        .catch(handleCampaignError);
      return { ok: true };
    }),

  pauseCampaign: campaignProcedure.mutation(async ({ ctx: { campaign } }) => {
    await campaignService
      .pauseCampaign({ campaignId: campaign.id, teamId: campaign.teamId })
      .catch(handleCampaignError);
    return { ok: true };
  }),

  resumeCampaign: campaignProcedure.mutation(async ({ ctx: { campaign } }) => {
    await campaignService
      .resumeCampaign({ campaignId: campaign.id, teamId: campaign.teamId })
      .catch(handleCampaignError);
    return { ok: true };
  }),

  generateImagePresignedUrl: campaignProcedure
    .input(z.object({ name: z.string(), type: z.string() }))
    .mutation(({ ctx: { team }, input }) => getImageUploadUrl(team.id, input)),
});
