import { z } from "zod";
import { TRPCError } from "@trpc/server";

import {
  createTRPCRouter,
  teamProcedure,
  protectedProcedure,
  domainProcedure,
} from "~/server/api/trpc";
import { db } from "~/server/db";
import {
  createDomain,
  deleteDomain,
  getDomain,
  getDomains,
  importDomainIdentities,
  listImportableDomainIdentities,
  updateDomain,
} from "~/server/service/domain-service";
import { sendEmail } from "~/server/service/email-service";
import { SesSettingsService } from "~/server/service/ses-settings-service";
import {
  getValidSesRegions,
  sesRegionSchema,
} from "~/lib/zod/ses-setting-schema";
import { isPlatformAdmin } from "~/server/platform-admin";
import { isSelfHosted } from "~/utils/common";

/**
 * Importing lists and claims identities of the instance's whole AWS account,
 * so only the admin of a self-hosted instance may do it.
 */
const sesIdentityImportProcedure = teamProcedure.use(async ({ ctx, next }) => {
  if (!isSelfHosted() || !(await isPlatformAdmin(ctx.session.user))) {
    throw new TRPCError({
      code: "FORBIDDEN",
      message:
        "Only the admin of a self-hosted instance can import SES identities",
    });
  }

  return next();
});

export const domainRouter = createTRPCRouter({
  getAvailableRegions: protectedProcedure.query(async () => {
    const settings = await SesSettingsService.getAllSettings();
    return getValidSesRegions(settings.map((setting) => setting.region));
  }),

  createDomain: teamProcedure
    .input(z.object({ name: z.string(), region: sesRegionSchema }))
    .mutation(async ({ ctx, input }) => {
      return createDomain(
        ctx.team.id,
        input.name,
        input.region,
        ctx.team.sesTenantId ?? undefined
      );
    }),

  listImportableIdentities: sesIdentityImportProcedure
    .input(z.object({ region: sesRegionSchema }))
    .query(async ({ input }) => {
      return listImportableDomainIdentities(input.region);
    }),

  importIdentities: sesIdentityImportProcedure
    .input(
      z.object({
        region: sesRegionSchema,
        names: z.array(z.string().min(1)).min(1).max(100),
      })
    )
    .mutation(async ({ ctx, input }) => {
      return importDomainIdentities(
        ctx.team.id,
        input.region,
        input.names,
        ctx.team.sesTenantId ?? undefined
      );
    }),

  startVerification: domainProcedure.mutation(async ({ ctx, input }) => {
    await ctx.db.domain.update({
      where: { id: input.id },
      data: { isVerifying: true },
    });
  }),

  domains: teamProcedure.query(async ({ ctx }) => {
    return getDomains(ctx.team.id);
  }),

  getDomain: domainProcedure.query(async ({ input, ctx }) => {
    return getDomain(input.id, ctx.team.id);
  }),

  updateDomain: domainProcedure
    .input(
      z.object({
        clickTracking: z.boolean().optional(),
        openTracking: z.boolean().optional(),
      })
    )
    .mutation(async ({ input }) => {
      return updateDomain(input.id, {
        clickTracking: input.clickTracking,
        openTracking: input.openTracking,
      });
    }),

  deleteDomain: domainProcedure.mutation(async ({ input }) => {
    await deleteDomain(input.id);
    return { success: true };
  }),

  sendTestEmailFromDomain: domainProcedure.mutation(
    async ({
      ctx: {
        session: { user },
        team,
      },
      input,
    }) => {
      const domain = await db.domain.findFirst({
        where: { id: input.id, teamId: team.id },
      });

      if (!domain) {
        throw new Error("Domain not found");
      }

      if (!user.email) {
        throw new Error("User email not found");
      }

      return sendEmail({
        teamId: team.id,
        to: user.email,
        from: `hello@${domain.name}`,
        subject: "useSend test email",
        text: "hello,\n\nuseSend is the best open source sending platform\n\ncheck out https://usesend.com",
        html: "<p>hello,</p><p>useSend is the best open source sending platform<p><p>check out <a href='https://usesend.com'>usesend.com</a>",
      });
    }
  ),
});
