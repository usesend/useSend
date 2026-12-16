import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { isPlatformAdmin } from "~/server/platform-admin";
import { isSelfHosted } from "~/utils/common";

import {
  createTRPCRouter,
  teamAdminProcedure,
  teamProcedure,
  protectedProcedure,
  domainAdminProcedure,
  domainProcedure,
} from "~/server/api/trpc";
import { db } from "~/server/db";
import {
  createDomain,
  deleteDomain,
  getDomain,
  getDomains,
  updateDomain,
} from "~/server/service/domain-service";
import { sendEmail } from "~/server/service/email-service";
import { SesSettingsService } from "~/server/service/ses-settings-service";
import {
  getValidSesRegions,
  sesRegionSchema,
} from "~/lib/zod/ses-setting-schema";

// SES verification belongs to the AWS account, not the requesting team.
function canImportExistingIdentity(
  user: Parameters<typeof isPlatformAdmin>[0],
  sesTenantId: string | null,
) {
  return isSelfHosted() && !sesTenantId && isPlatformAdmin(user);
}

export const domainRouter = createTRPCRouter({
  getAvailableRegions: protectedProcedure.query(async () => {
    const settings = await SesSettingsService.getAllSettings();
    return getValidSesRegions(settings.map((setting) => setting.region));
  }),

  canImportExistingIdentity: teamProcedure.query(({ ctx }) =>
    canImportExistingIdentity(ctx.session.user, ctx.team.sesTenantId),
  ),

  createDomain: teamAdminProcedure
    .input(
      z.object({
        name: z.string(),
        region: sesRegionSchema,
        importExisting: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (
        input.importExisting &&
        !(await canImportExistingIdentity(ctx.session.user, ctx.team.sesTenantId))
      ) {
        throw new TRPCError({ code: "FORBIDDEN" });
      }

      return createDomain(
        ctx.team.id,
        input.name,
        input.region,
        ctx.team.sesTenantId ?? undefined,
        input.importExisting,
      );
    }),

  startVerification: domainAdminProcedure.mutation(async ({ ctx, input }) => {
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

  updateDomain: domainAdminProcedure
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

  deleteDomain: domainAdminProcedure.mutation(async ({ input }) => {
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
