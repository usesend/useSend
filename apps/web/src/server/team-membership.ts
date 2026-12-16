// TeamUser has no creation timestamp. The lowest team ID is current for
// both the dashboard's first membership and tRPC's authorization checks.
export function userMembershipQuery(userId: number) {
  return {
    where: { userId },
    orderBy: { teamId: "asc" },
    include: { team: true },
  } as const;
}
