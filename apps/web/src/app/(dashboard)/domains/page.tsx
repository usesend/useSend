"use client";

import DomainsList from "./domain-list";
import AddDomain from "./add-domain";
import { H1 } from "@usesend/ui";
import { TeamAdminAction } from "~/components/team/TeamAdminAction";

export default function DomainsPage() {
  return (
    <div>
      <div className="flex justify-between items-center">
        <H1>Domains</H1>
        <TeamAdminAction resource="domains">
          <AddDomain />
        </TeamAdminAction>
      </div>
      <DomainsList />
    </div>
  );
}
