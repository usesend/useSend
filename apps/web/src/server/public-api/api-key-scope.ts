import { NEW_CONTACT_BOOK_DOUBLE_OPT_IN_DEFAULTS } from "~/lib/constants/double-opt-in";
import { db } from "~/server/db";
import { UnsendApiError } from "~/server/public-api/api-error";
import { getDoubleOptInFallbackFrom } from "~/server/service/double-opt-in-service";
import {
  type DomainDbClient,
  validateApiKeyDomainAccess,
} from "~/server/service/domain-service";

type ScopedTeam = {
  id: number;
  apiKey: { domainId: number | null };
};

/**
 * API keys can be restricted to one domain. A restricted key may only touch
 * campaigns that send from that domain; anything else looks like it doesn't
 * exist, the same way the domain routes behave.
 */
export async function assertCampaignInApiKeyScope(
  team: ScopedTeam,
  campaignId: string,
) {
  const domainId = team.apiKey.domainId;
  if (!domainId) {
    return;
  }

  const campaign = await db.campaign.findFirst({
    where: { id: campaignId, teamId: team.id, domainId },
    select: { id: true },
  });

  if (!campaign) {
    throw new UnsendApiError({
      code: "NOT_FOUND",
      message: "Campaign not found",
    });
  }
}

/** Domain-restricted API keys can't create new domains. */
export function assertApiKeyCanCreateDomains(team: ScopedTeam) {
  if (team.apiKey.domainId) {
    throw new UnsendApiError({
      code: "FORBIDDEN",
      message: "API key is restricted to a single domain and cannot create domains",
    });
  }
}

type DoubleOptInFields = {
  doubleOptInEnabled?: boolean;
  doubleOptInFrom?: string | null;
  doubleOptInSubject?: string;
  doubleOptInContent?: string;
};

/**
 * A domain-restricted key may only set up double opt-in emails that send from
 * its own domain, the same rule the email and campaign routes apply to `from`.
 * Checks the sender the confirmation would actually use once the request is
 * applied: the configured address, or the team's fallback when it's empty.
 *
 * `existing` is the contact book being updated, or null when creating one, in
 * which case the new book's double opt-in defaults apply and are always checked.
 */
export async function assertApiKeyCanUseDoubleOptInSender(
  team: ScopedTeam,
  request: DoubleOptInFields,
  existing: {
    doubleOptInEnabled: boolean;
    doubleOptInFrom: string | null;
  } | null,
  client: DomainDbClient = db,
) {
  if (!team.apiKey.domainId) {
    return;
  }

  const requestedFrom = request.doubleOptInFrom?.trim();
  if (requestedFrom) {
    await validateApiKeyDomainAccess(
      requestedFrom,
      team.id,
      team.apiKey,
      client,
    );
    return;
  }

  const changesDoubleOptIn =
    existing === null ||
    request.doubleOptInEnabled !== undefined ||
    request.doubleOptInFrom !== undefined ||
    request.doubleOptInSubject !== undefined ||
    request.doubleOptInContent !== undefined;
  const enabled =
    request.doubleOptInEnabled ??
    (existing
      ? existing.doubleOptInEnabled
      : NEW_CONTACT_BOOK_DOUBLE_OPT_IN_DEFAULTS.doubleOptInEnabled);

  if (!changesDoubleOptIn || !enabled) {
    return;
  }

  const configuredFrom =
    request.doubleOptInFrom === undefined
      ? existing?.doubleOptInFrom?.trim()
      : undefined;
  const effectiveFrom =
    configuredFrom || (await getDoubleOptInFallbackFrom(team.id, client));

  // No verified domain means no confirmation email can be sent at all.
  if (!effectiveFrom) {
    return;
  }

  await validateApiKeyDomainAccess(effectiveFrom, team.id, team.apiKey, client);
}
