import { z } from "zod";
import {
  teamProcedure,
  createTRPCRouter,
  templateProcedure,
} from "~/server/api/trpc";
import { getImageUploadUrl } from "~/server/service/storage-service";
import * as templateService from "~/server/service/template-service";

const byId = teamProcedure.input(z.object({ templateId: z.string() }));

export const templateRouter = createTRPCRouter({
  getTemplates: teamProcedure
    .input(z.object({ page: z.number().optional() }))
    .query(({ ctx: { team }, input }) =>
      templateService.getTemplates(team.id, input.page || 1),
    ),

  createTemplate: teamProcedure
    .input(z.object({ name: z.string(), subject: z.string() }))
    .mutation(({ ctx: { team }, input }) =>
      templateService.createTemplate(team.id, input),
    ),

  updateTemplate: templateProcedure
    .input(
      z.object({
        name: z.string().optional(),
        subject: z.string().optional(),
        content: z.string().optional(),
      }),
    )
    .mutation(({ ctx: { team }, input }) =>
      templateService.updateTemplate(team.id, input),
    ),

  deleteTemplate: byId.mutation(({ ctx: { team }, input }) =>
    templateService.deleteTemplate(team.id, input.templateId),
  ),

  getTemplate: byId.query(({ ctx: { team }, input }) =>
    templateService.getTemplate(team.id, input.templateId),
  ),

  duplicateTemplate: byId.mutation(({ ctx: { team }, input }) =>
    templateService.duplicateTemplate(team.id, input.templateId),
  ),

  generateImagePresignedUrl: templateProcedure
    .input(z.object({ name: z.string(), type: z.string() }))
    .mutation(({ ctx: { team }, input }) => getImageUploadUrl(team.id, input)),
});
