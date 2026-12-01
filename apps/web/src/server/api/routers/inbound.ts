import { z } from "zod";

import { createTRPCRouter, teamProcedure } from "~/server/api/trpc";
import { db } from "~/server/db";

const listSelect = {
  id: true,
  fromAddress: true,
  toAddresses: true,
  subject: true,
  receivedAt: true,
  calendarMethod: true,
  rsvpStatus: true,
  rsvpAttendee: true,
  domain: { select: { id: true, name: true } },
} as const;

export const inboundRouter = createTRPCRouter({
  // Received mail for the team, newest first. Bodies are not included.
  list: teamProcedure
    .input(
      z.object({
        page: z.number().min(1).default(1),
        limit: z.number().min(1).max(100).default(20),
        domainId: z.number().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const where = {
        teamId: ctx.team.id,
        ...(input.domainId ? { domainId: input.domainId } : {}),
      };

      const [emails, total] = await Promise.all([
        db.inboundEmail.findMany({
          where,
          select: listSelect,
          orderBy: { receivedAt: "desc" },
          skip: (input.page - 1) * input.limit,
          take: input.limit,
        }),
        db.inboundEmail.count({ where }),
      ]);

      return {
        emails,
        pagination: {
          page: input.page,
          limit: input.limit,
          totalCount: total,
          totalPages: Math.ceil(total / input.limit),
          hasNext: input.page * input.limit < total,
          hasPrev: input.page > 1,
        },
      };
    }),

  // One received message, including its text and HTML body.
  get: teamProcedure
    .input(z.object({ id: z.number() }))
    .query(async ({ ctx, input }) => {
      return db.inboundEmail.findFirst({
        where: { id: input.id, teamId: ctx.team.id },
        select: {
          ...listSelect,
          text: true,
          html: true,
          eventUid: true,
        },
      });
    }),
});
