"use client";

import { H1 } from "@usesend/ui";
import { TeamAdminAction } from "~/components/team/TeamAdminAction";
import { AddWebhook } from "./add-webhook";
import { WebhookList } from "./webhook-list";

export default function WebhooksPage() {
  return (
    <div>
      <div className="flex items-center justify-between">
        <H1>Webhooks</H1>
        <TeamAdminAction resource="webhooks">
          <AddWebhook />
        </TeamAdminAction>
      </div>
      <WebhookList />
    </div>
  );
}
