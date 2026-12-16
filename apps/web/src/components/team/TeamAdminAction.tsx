"use client";

import type { ReactNode } from "react";
import { useTeam } from "~/providers/team-context";

export function TeamAdminAction({
  children,
  resource,
}: {
  children: ReactNode;
  resource: string;
}) {
  const { currentIsAdmin, isLoading } = useTeam();
  if (isLoading) return null;
  if (currentIsAdmin) return children;

  return (
    <p className="text-sm text-muted-foreground">
      Only team admins can manage {resource}.
    </p>
  );
}
