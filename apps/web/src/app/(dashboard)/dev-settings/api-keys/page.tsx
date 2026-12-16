"use client";

import AddApiKey from "./add-api-key";
import ApiList from "./api-list";
import { H1 } from "@usesend/ui";
import { TeamAdminAction } from "~/components/team/TeamAdminAction";

export default function ApiKeysPage() {
  return (
    <div>
      <div className="flex justify-between items-center">
        <H1>API Keys</H1>
        <TeamAdminAction resource="API keys">
          <AddApiKey />
        </TeamAdminAction>
      </div>
      <ApiList />
    </div>
  );
}
