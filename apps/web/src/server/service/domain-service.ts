import dns from "dns";
import util from "util";
import * as tldts from "tldts";
import * as ses from "~/server/aws/ses";
import { db } from "~/server/db";
import { env } from "~/env";
import { renderDomainVerificationStatusEmail } from "~/server/email-templates";
import { logger } from "~/server/logger/log";
import { sendMail } from "~/server/mailer";
import { getRedis, redisKey } from "~/server/redis";
import { SesSettingsService } from "./ses-settings-service";
import { UnsendApiError } from "../public-api/api-error";
import {
  ApiKey,
  DkimSigningType,
  DomainStatus,
  type Domain,
} from "@prisma/client";
import type { GetEmailIdentityCommandOutput } from "@aws-sdk/client-sesv2";
import {
  type DomainPayload,
  type DomainWebhookEventType,
} from "@usesend/lib/src/webhook/webhook-events";
import { LimitService } from "./limit-service";
import { withPlanLimitLock } from "./plan-limit-lock";
import type { DomainDnsRecord } from "~/types/domain";
import { parseFromAddress } from "~/server/utils/from-address";
import { WebhookService } from "./webhook-service";

const DOMAIN_STATUS_VALUES = new Set(Object.values(DomainStatus));
export const DOMAIN_UNVERIFIED_RECHECK_MS = 6 * 60 * 60 * 1000;
export const DOMAIN_VERIFIED_RECHECK_MS = 30 * 24 * 60 * 60 * 1000;
const VERIFIED_DOMAIN_STATUSES = new Set<DomainStatus>([DomainStatus.SUCCESS]);

type DomainVerificationState = {
  hasEverVerified: boolean;
  lastCheckedAt: Date | null;
  lastNotifiedStatus: DomainStatus | null;
};

type DomainWithDnsRecords = Domain & { dnsRecords: DomainDnsRecord[] };

type DomainVerificationRefreshResult = DomainWithDnsRecords & {
  verificationError: string | null;
  lastCheckedTime: string | null;
  previousStatus: DomainStatus;
  statusChanged: boolean;
  hasEverVerified: boolean;
};

function parseDomainStatus(status?: string | null): DomainStatus {
  if (!status) {
    return DomainStatus.NOT_STARTED;
  }

  const normalized = status.toUpperCase();

  if (DOMAIN_STATUS_VALUES.has(normalized as DomainStatus)) {
    return normalized as DomainStatus;
  }

  return DomainStatus.NOT_STARTED;
}

/** DNS record names are shown relative to the registrable domain. */
function relativeToBaseDomain(hostname: string, domainName: string) {
  const baseDomain = tldts.getDomain(domainName);
  if (baseDomain && hostname.endsWith(`.${baseDomain}`)) {
    return hostname.slice(0, -(baseDomain.length + 1));
  }
  return hostname;
}

/**
 * The MAIL FROM domain that needs MX and SPF records, relative to the base
 * domain, or null if SES uses its own MAIL FROM domain.
 */
function getMailFromRecordName(domain: Domain) {
  if (!domain.isImported) {
    return domain.subdomain ? `mail.${domain.subdomain}` : "mail";
  }

  return domain.mailFromDomain
    ? relativeToBaseDomain(domain.mailFromDomain, domain.name)
    : null;
}

function buildDkimRecords(
  domain: Domain,
  subdomainSuffix: string,
): DomainDnsRecord[] {
  const status = parseDomainStatus(domain.dkimStatus);

  if (domain.dkimSigningType === DkimSigningType.EASY_DKIM) {
    const hostedZone = domain.dkimHostedZone ?? "dkim.amazonses.com";
    return domain.dkimTokens.map((token) => ({
      type: "CNAME",
      name: `${token}._domainkey${subdomainSuffix}`,
      value: `${token}.${hostedZone}`,
      ttl: "Auto",
      status,
    }));
  }

  const dkimSelector = domain.dkimSelector ?? "usesend";
  return [
    {
      type: "TXT",
      name: `${dkimSelector}._domainkey${subdomainSuffix}`,
      // An imported identity signing with its own key: useSend never had the
      // public key, so it can only show where the record lives.
      value: domain.publicKey ? `p=${domain.publicKey}` : "",
      ttl: "Auto",
      status,
    },
  ];
}

function buildDnsRecords(domain: Domain): DomainDnsRecord[] {
  const subdomainSuffix = domain.subdomain ? `.${domain.subdomain}` : "";
  const mailFromName = getMailFromRecordName(domain);

  const spfStatus = parseDomainStatus(domain.spfDetails);
  const dmarcStatus = domain.dmarcAdded
    ? DomainStatus.SUCCESS
    : DomainStatus.NOT_STARTED;

  const mxRecords: DomainDnsRecord[] = mailFromName
    ? [
        {
          type: "MX",
          name: mailFromName,
          value: `feedback-smtp.${domain.region}.amazonses.com`,
          ttl: "Auto",
          priority: "10",
          status: spfStatus,
        },
      ]
    : [];
  const spfRecords: DomainDnsRecord[] = mailFromName
    ? [
        {
          type: "TXT",
          name: mailFromName,
          value: "v=spf1 include:amazonses.com ~all",
          ttl: "Auto",
          status: spfStatus,
        },
      ]
    : [];

  return [
    ...mxRecords,
    ...buildDkimRecords(domain, subdomainSuffix),
    ...spfRecords,
    {
      type: "TXT",
      name: "_dmarc",
      value: "v=DMARC1; p=none;",
      ttl: "Auto",
      status: dmarcStatus,
      recommended: true,
    },
  ];
}

/**
 * The DKIM and MAIL FROM setup of an existing SES identity, in the shape
 * stored on an imported domain.
 */
function getImportedIdentityAttributes(
  identity: Pick<
    GetEmailIdentityCommandOutput,
    "DkimAttributes" | "MailFromAttributes"
  >,
) {
  const dkim = identity.DkimAttributes;
  const usesOwnKey = dkim?.SigningAttributesOrigin === "EXTERNAL";

  return {
    dkimSigningType: usesOwnKey
      ? DkimSigningType.BYODKIM
      : DkimSigningType.EASY_DKIM,
    // For an identity with its own key, the only token is its selector.
    dkimSelector: usesOwnKey ? (dkim?.Tokens?.[0] ?? null) : null,
    dkimTokens: usesOwnKey ? [] : (dkim?.Tokens ?? []),
    dkimHostedZone: usesOwnKey
      ? null
      : (dkim?.SigningHostedZone?.replace(/\.$/, "") ?? null),
    mailFromDomain:
      identity.MailFromAttributes?.MailFromDomain?.toLowerCase() || null,
  };
}

function withDnsRecords<T extends Domain>(
  domain: T,
): T & { dnsRecords: DomainDnsRecord[] } {
  return {
    ...domain,
    dnsRecords: buildDnsRecords(domain),
  };
}

const dnsResolveTxt = util.promisify(dns.resolveTxt);

function getDomainVerificationKey(kind: string, domainId: number) {
  return redisKey(`domain:verification:${kind}:${domainId}`);
}

function normalizeDate(value: string | null | undefined) {
  if (!value) {
    return null;
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

async function getDomainVerificationState(
  domainId: number,
): Promise<DomainVerificationState> {
  const redis = getRedis();
  const [lastCheckedValue, lastNotifiedStatusValue, hasEverVerifiedValue] =
    await redis.mget([
      getDomainVerificationKey("last-check", domainId),
      getDomainVerificationKey("last-notified-status", domainId),
      getDomainVerificationKey("has-ever-verified", domainId),
    ]);

  return {
    hasEverVerified: hasEverVerifiedValue === "1",
    lastCheckedAt: normalizeDate(lastCheckedValue),
    lastNotifiedStatus: DOMAIN_STATUS_VALUES.has(
      (lastNotifiedStatusValue ?? "") as DomainStatus,
    )
      ? (lastNotifiedStatusValue as DomainStatus)
      : null,
  };
}

async function setDomainVerificationCheckedAt(
  domainId: number,
  checkedAt: Date,
) {
  await getRedis().set(
    getDomainVerificationKey("last-check", domainId),
    checkedAt.toISOString(),
  );
}

async function markDomainEverVerified(domainId: number) {
  await getRedis().set(
    getDomainVerificationKey("has-ever-verified", domainId),
    "1",
  );
}

async function setLastNotifiedDomainStatus(
  domainId: number,
  status: DomainStatus,
) {
  await getRedis().set(
    getDomainVerificationKey("last-notified-status", domainId),
    status,
  );
}

async function reserveDomainStatusNotification(
  domainId: number,
  status: DomainStatus,
) {
  const result = await getRedis().set(
    getDomainVerificationKey(`notification-lock:${status}`, domainId),
    "1",
    "EX",
    300,
    "NX",
  );

  return result === "OK";
}

async function clearDomainVerificationState(domainId: number) {
  await getRedis().del(
    getDomainVerificationKey("last-check", domainId),
    getDomainVerificationKey("last-notified-status", domainId),
    getDomainVerificationKey("has-ever-verified", domainId),
  );
}

function shouldContinueVerifying(
  verificationStatus: DomainStatus,
  dkimStatus: string | undefined,
  spfDetails: string | undefined,
) {
  if (
    verificationStatus === DomainStatus.SUCCESS &&
    dkimStatus === DomainStatus.SUCCESS &&
    spfDetails === DomainStatus.SUCCESS
  ) {
    return false;
  }

  return verificationStatus !== DomainStatus.FAILED;
}

function shouldSendDomainStatusNotification({
  previousStatus,
  currentStatus,
  hasEverVerified,
  lastNotifiedStatus,
}: {
  previousStatus: DomainStatus;
  currentStatus: DomainStatus;
  hasEverVerified: boolean;
  lastNotifiedStatus: DomainStatus | null;
}) {
  if (lastNotifiedStatus === null && currentStatus === previousStatus) {
    return false;
  }

  if (hasEverVerified) {
    return currentStatus !== lastNotifiedStatus;
  }

  if (
    currentStatus !== DomainStatus.SUCCESS &&
    currentStatus !== DomainStatus.FAILED
  ) {
    return false;
  }

  return currentStatus !== lastNotifiedStatus;
}

async function sendDomainStatusNotification({
  domain,
  previousStatus,
}: {
  domain: Domain;
  previousStatus: DomainStatus;
}) {
  const recipients = (
    await db.teamUser.findMany({
      where: {
        teamId: domain.teamId,
      },
      include: {
        user: true,
      },
    })
  )
    .map((teamUser) => teamUser.user?.email)
    .filter((email): email is string => Boolean(email));

  if (recipients.length === 0) {
    logger.info(
      { domainId: domain.id, teamId: domain.teamId },
      "[DomainService]: Skipping domain status email because team has no recipients",
    );
    return;
  }

  const subject =
    domain.status === DomainStatus.SUCCESS
      ? `useSend: ${domain.name} is verified`
      : previousStatus === DomainStatus.SUCCESS
        ? `useSend: ${domain.name} verification status changed`
        : `useSend: ${domain.name} verification failed`;

  const domainUrl = `${env.NEXTAUTH_URL}/domains/${domain.id}`;
  const html = await renderDomainVerificationStatusEmail({
    domainName: domain.name,
    currentStatus: domain.status,
    previousStatus,
    domainUrl,
  });
  const statusMessage =
    domain.status === DomainStatus.SUCCESS
      ? `Your domain ${domain.name} is now verified, and you can start sending emails.`
      : `Your domain ${domain.name} could not be verified because the DNS records are not set up correctly yet. Please review your DNS settings and try again.`;
  const textLines = [
    "Hey,",
    null,
    statusMessage,
    null,
    `Open domain settings: ${domainUrl}`,
    null,
    "Thanks,",
    "useSend Team",
  ].filter((value): value is string => Boolean(value));

  await Promise.all(
    recipients.map((email) =>
      sendMail(email, subject, textLines.join("\n"), html, "hey@usesend.com"),
    ),
  );
}

function buildDomainPayload(domain: Domain): DomainPayload {
  return {
    id: domain.id,
    name: domain.name,
    status: domain.status,
    region: domain.region,
    createdAt: domain.createdAt.toISOString(),
    updatedAt: domain.updatedAt.toISOString(),
    clickTracking: domain.clickTracking,
    openTracking: domain.openTracking,
    subdomain: domain.subdomain,
    sesTenantId: domain.sesTenantId,
    dkimStatus: domain.dkimStatus,
    spfDetails: domain.spfDetails,
    dmarcAdded: domain.dmarcAdded,
  };
}

/** A client that can read domains: `db` or a transaction. */
export type DomainDbClient = Pick<typeof db, "domain">;

export async function validateDomainFromEmail(
  email: string,
  teamId: number,
  client: DomainDbClient = db,
) {
  const fromDomain = parseFromAddress(email)?.domain;

  if (!fromDomain) {
    throw new UnsendApiError({
      code: "BAD_REQUEST",
      message: "From email is invalid",
    });
  }

  const domain = await client.domain.findFirst({
    where: { name: fromDomain, teamId },
  });

  if (!domain) {
    throw new UnsendApiError({
      code: "BAD_REQUEST",
      message: `Domain: ${fromDomain} of from email is wrong. Use the domain verified by useSend`,
    });
  }

  if (domain.status !== "SUCCESS") {
    throw new UnsendApiError({
      code: "BAD_REQUEST",
      message: `Domain: ${fromDomain} is not verified`,
    });
  }

  return domain;
}

export async function validateApiKeyDomainAccess(
  email: string,
  teamId: number,
  apiKey: Pick<ApiKey, "domainId">,
  client: DomainDbClient = db,
) {
  // First validate the domain exists and is verified
  const domain = await validateDomainFromEmail(email, teamId, client);

  // If API key has no domain restriction (domainId is null), allow all domains
  if (!apiKey.domainId) {
    return domain;
  }

  // If API key is restricted to a specific domain, check if it matches
  if (apiKey.domainId !== domain.id) {
    throw new UnsendApiError({
      code: "FORBIDDEN",
      message: `API key does not have access to domain: ${domain.name}`,
    });
  }

  return domain;
}

export async function createDomain(
  teamId: number,
  name: string,
  region: string,
  sesTenantId?: string,
) {
  return withPlanLimitLock(teamId, "domain", () =>
    createDomainUnlocked(teamId, name, region, sesTenantId),
  );
}

async function createDomainUnlocked(
  teamId: number,
  name: string,
  region: string,
  sesTenantId?: string,
) {
  const domainStr = tldts.getDomain(name);

  logger.info({ domainStr, name, region }, "Creating domain");

  if (!domainStr) {
    throw new Error("Invalid domain");
  }

  const setting = await SesSettingsService.getSetting(region);

  if (!setting) {
    throw new Error("Ses setting not found");
  }

  const { isLimitReached, reason } =
    await LimitService.checkDomainLimit(teamId);

  if (isLimitReached) {
    throw new UnsendApiError({
      code: "FORBIDDEN",
      message: reason ?? "Domain limit reached",
    });
  }

  const subdomain = tldts.getSubdomain(name);
  const dkimSelector = "usesend";
  const publicKey = await ses.addDomain(
    name,
    region,
    sesTenantId,
    dkimSelector,
  );

  const domain = await db.domain.create({
    data: {
      name,
      publicKey,
      teamId,
      subdomain,
      region,
      sesTenantId,
      dkimSelector,
      dkimStatus: DomainStatus.NOT_STARTED,
      spfDetails: DomainStatus.NOT_STARTED,
    },
  });

  await emitDomainEvent(domain, "domain.created");

  return withDnsRecords(domain);
}

export type ImportableDomainIdentity = {
  name: string;
  verificationStatus: DomainStatus;
  sendingEnabled: boolean;
};

/**
 * Domain identities in an SES region that no team in useSend has yet. Only
 * for the admin of a self-hosted instance: it lists everything in the
 * instance's AWS account.
 */
export async function listImportableDomainIdentities(
  region: string,
): Promise<ImportableDomainIdentity[]> {
  const setting = await SesSettingsService.getSetting(region);

  if (!setting) {
    throw new UnsendApiError({
      code: "BAD_REQUEST",
      message: `SES is not set up for region ${region}`,
    });
  }

  const identities = await ses.listDomainIdentities(region);
  const names = identities.map((identity) => identity.IdentityName!);

  if (names.length === 0) {
    return [];
  }

  // Domain names are unique across all teams, so a name any team uses is taken.
  const knownDomains = await db.domain.findMany({
    where: { name: { in: names, mode: "insensitive" } },
    select: { name: true },
  });
  const knownNames = new Set(
    knownDomains.map((domain) => domain.name.toLowerCase()),
  );

  return identities
    .filter((identity) => !knownNames.has(identity.IdentityName!.toLowerCase()))
    .map((identity) => ({
      name: identity.IdentityName!,
      verificationStatus: parseDomainStatus(identity.VerificationStatus),
      sendingEnabled: identity.SendingEnabled ?? false,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Adds domain identities that already exist in SES to a team, keeping their
 * DKIM and MAIL FROM setup. Each name is imported on its own, so one failure
 * does not stop the others.
 */
export async function importDomainIdentities(
  teamId: number,
  region: string,
  names: string[],
  sesTenantId?: string,
) {
  const imported: DomainWithDnsRecords[] = [];
  const failed: { name: string; error: string }[] = [];
  const uniqueNames = [
    ...new Set(names.map((name) => name.trim().toLowerCase())),
  ];

  for (const name of uniqueNames) {
    try {
      imported.push(
        await withPlanLimitLock(teamId, "domain", () =>
          importDomainIdentity(teamId, region, name, sesTenantId),
        ),
      );
    } catch (error) {
      logger.error(
        { err: error, teamId, region, name },
        "[DomainService]: Failed to import SES domain identity",
      );
      failed.push({
        name,
        error: error instanceof Error ? error.message : "Import failed",
      });
    }
  }

  return { imported, failed };
}

async function importDomainIdentity(
  teamId: number,
  region: string,
  name: string,
  sesTenantId?: string,
) {
  if (!tldts.getDomain(name)) {
    throw new Error("Invalid domain");
  }

  const setting = await SesSettingsService.getSetting(region);

  if (!setting) {
    throw new Error(`SES is not set up for region ${region}`);
  }

  const { isLimitReached, reason } =
    await LimitService.checkDomainLimit(teamId);

  if (isLimitReached) {
    throw new Error(reason ?? "Domain limit reached");
  }

  const existingDomain = await db.domain.findFirst({
    where: { name: { equals: name, mode: "insensitive" } },
    select: { id: true },
  });

  if (existingDomain) {
    throw new Error("Domain is already added to useSend");
  }

  // Throws if the identity does not exist in this region.
  const identity = await ses.getDomainIdentity(name, region);

  if (identity.IdentityType !== "DOMAIN") {
    throw new Error("Not a domain identity");
  }

  if (sesTenantId) {
    await ses.associateDomainWithTenant(name, region, sesTenantId);
  }

  let domain: Domain;

  try {
    domain = await db.domain.create({
      data: {
        name,
        teamId,
        region,
        subdomain: tldts.getSubdomain(name),
        sesTenantId,
        // The signing key, if any, belongs to the existing identity.
        publicKey: "",
        isImported: true,
        ...getImportedIdentityAttributes(identity),
        status: parseDomainStatus(identity.VerificationStatus?.toString()),
        dkimStatus: identity.DkimAttributes?.Status?.toString() ?? null,
        spfDetails:
          identity.MailFromAttributes?.MailFromDomainStatus?.toString() ?? null,
        // The first refresh checks DMARC and settles the verification state.
        isVerifying: true,
      },
    });
  } catch (error) {
    if (sesTenantId) {
      // Don't leave the identity tied to the tenant without a domain.
      await ses
        .deleteDomain(name, region, sesTenantId, { keepIdentity: true })
        .catch((cleanupError) =>
          logger.error(
            { err: cleanupError, teamId, region, name },
            "[DomainService]: Failed to remove tenant association after a failed import",
          ),
        );
    }
    throw error;
  }

  logger.info(
    { domainId: domain.id, teamId, region, name },
    "[DomainService]: Imported SES domain identity",
  );

  await emitDomainEvent(domain, "domain.created");

  return withDnsRecords(domain);
}

export async function getDomain(id: number, teamId: number) {
  let domain = await db.domain.findUnique({
    where: {
      id,
      teamId,
    },
  });

  if (!domain) {
    throw new UnsendApiError({
      code: "NOT_FOUND",
      message: "Domain not found",
    });
  }

  if (domain.isVerifying) {
    return refreshDomainVerification(domain);
  }

  return withDnsRecords(domain);
}

export async function refreshDomainVerification(
  domainOrId: number | Domain,
): Promise<DomainVerificationRefreshResult> {
  const domain =
    typeof domainOrId === "number"
      ? await db.domain.findUnique({ where: { id: domainOrId } })
      : domainOrId;

  if (!domain) {
    throw new UnsendApiError({
      code: "NOT_FOUND",
      message: "Domain not found",
    });
  }

  const verificationState = await getDomainVerificationState(domain.id);
  const previousStatus = domain.status;
  const domainIdentity = await ses.getDomainIdentity(
    domain.name,
    domain.region,
  );
  const dkimStatus = domainIdentity.DkimAttributes?.Status?.toString();
  const spfDetails =
    domainIdentity.MailFromAttributes?.MailFromDomainStatus?.toString();
  const verificationError =
    domainIdentity.VerificationInfo?.ErrorType?.toString() ?? null;
  const verificationStatus = parseDomainStatus(
    domainIdentity.VerificationStatus?.toString(),
  );
  const lastCheckedTime = domainIdentity.VerificationInfo?.LastCheckedTimestamp;
  const baseDomain = tldts.getDomain(domain.name);
  const _dmarcRecord = baseDomain ? await getDmarcRecord(baseDomain) : null;
  const dmarcRecord = _dmarcRecord?.[0]?.[0];
  const checkedAt = new Date();
  // An imported identity is configured outside useSend, so follow whatever
  // DKIM and MAIL FROM setup it has in SES now.
  const importedAttributes = domain.isImported
    ? getImportedIdentityAttributes(domainIdentity)
    : null;
  // Its DKIM or MAIL FROM may never be set up, so it is done verifying once
  // SES has settled the identity itself.
  const isVerifying = domain.isImported
    ? verificationStatus !== DomainStatus.SUCCESS &&
      verificationStatus !== DomainStatus.FAILED
    : shouldContinueVerifying(verificationStatus, dkimStatus, spfDetails);

  const updatedDomain = await db.domain.update({
    where: {
      id: domain.id,
    },
    data: {
      ...importedAttributes,
      dkimStatus: dkimStatus ?? null,
      spfDetails: spfDetails ?? null,
      status: verificationStatus,
      errorMessage: verificationError,
      dmarcAdded: Boolean(dmarcRecord),
      isVerifying,
    },
  });

  await setDomainVerificationCheckedAt(domain.id, checkedAt);

  if (updatedDomain.status === DomainStatus.SUCCESS) {
    await markDomainEverVerified(domain.id);
  }

  if (
    shouldSendDomainStatusNotification({
      previousStatus,
      currentStatus: updatedDomain.status,
      hasEverVerified:
        verificationState.hasEverVerified ||
        updatedDomain.status === DomainStatus.SUCCESS,
      lastNotifiedStatus: verificationState.lastNotifiedStatus,
    })
  ) {
    const reservedNotification = await reserveDomainStatusNotification(
      domain.id,
      updatedDomain.status,
    );

    if (reservedNotification) {
      try {
        await sendDomainStatusNotification({
          domain: updatedDomain,
          previousStatus,
        });
        await setLastNotifiedDomainStatus(domain.id, updatedDomain.status);
      } catch (error) {
        logger.error(
          { err: error, domainId: domain.id, status: updatedDomain.status },
          "[DomainService]: Failed to send domain status notification",
        );
      }
    }
  }

  const normalizedDomain = {
    ...updatedDomain,
    dkimStatus: dkimStatus ?? null,
    spfDetails: spfDetails ?? null,
    dmarcAdded: Boolean(dmarcRecord),
  } satisfies Domain;

  const domainWithDns = withDnsRecords(normalizedDomain);
  const normalizedLastCheckedTime =
    lastCheckedTime instanceof Date
      ? lastCheckedTime.toISOString()
      : lastCheckedTime != null
        ? String(lastCheckedTime)
        : null;

  if (previousStatus !== domainWithDns.status) {
    const eventType: DomainWebhookEventType =
      domainWithDns.status === DomainStatus.SUCCESS
        ? "domain.verified"
        : "domain.updated";
    await emitDomainEvent(domainWithDns, eventType);
  }

  return {
    ...domainWithDns,
    dkimStatus: normalizedDomain.dkimStatus,
    spfDetails: normalizedDomain.spfDetails,
    verificationError,
    lastCheckedTime: normalizedLastCheckedTime,
    dmarcAdded: normalizedDomain.dmarcAdded,
    previousStatus,
    statusChanged: previousStatus !== domainWithDns.status,
    hasEverVerified:
      verificationState.hasEverVerified ||
      domainWithDns.status === DomainStatus.SUCCESS,
  };
}

export async function updateDomain(
  id: number,
  data: { clickTracking?: boolean; openTracking?: boolean },
) {
  const updated = await db.domain.update({
    where: { id },
    data,
  });

  await emitDomainEvent(updated, "domain.updated");

  return updated;
}

export async function deleteDomain(id: number) {
  const domain = await db.domain.findUnique({
    where: { id },
  });

  if (!domain) {
    throw new Error("Domain not found");
  }

  // Imported identities may be used by other tools, so they stay in SES.
  const deleted = await ses.deleteDomain(
    domain.name,
    domain.region,
    domain.sesTenantId ?? undefined,
    { keepIdentity: domain.isImported },
  );

  if (!deleted) {
    throw new Error("Error in deleting domain");
  }

  // API keys restricted to this domain would otherwise fall back to
  // domainId = null (onDelete: SetNull) and become unrestricted team keys.
  // Revoke them together with the domain instead.
  const [, deletedRecord] = await db.$transaction([
    db.apiKey.deleteMany({ where: { domainId: id } }),
    db.domain.delete({ where: { id } }),
  ]);
  try {
    await clearDomainVerificationState(id);
  } catch (error) {
    logger.error(
      { err: error, domainId: id },
      "[DomainService]: Failed to clear domain verification state",
    );
  }

  await emitDomainEvent(domain, "domain.deleted");

  return deletedRecord;
}

export async function getDomains(
  teamId: number,
  options?: { domainId?: number },
) {
  const domains = await db.domain.findMany({
    where: {
      teamId,
      ...(options?.domainId ? { id: options.domainId } : {}),
    },
    orderBy: {
      createdAt: "desc",
    },
  });

  return domains.map((d) => withDnsRecords(d));
}

async function getDmarcRecord(domain: string) {
  try {
    const dmarcRecord = await dnsResolveTxt(`_dmarc.${domain}`);
    return dmarcRecord;
  } catch (error) {
    logger.error({ err: error, domain }, "Error fetching DMARC record");
    return null; // or handle error as appropriate
  }
}

async function emitDomainEvent(domain: Domain, type: DomainWebhookEventType) {
  try {
    await WebhookService.emit(domain.teamId, type, buildDomainPayload(domain), {
      domainId: domain.id,
    });
  } catch (error) {
    logger.error(
      { error, domainId: domain.id, type },
      "[DomainService]: Failed to emit domain webhook event",
    );
  }
}

export async function isDomainVerificationDue(domain: Domain) {
  const verificationState = await getDomainVerificationState(domain.id);

  if (
    !verificationState.hasEverVerified &&
    domain.status === DomainStatus.FAILED &&
    !domain.isVerifying
  ) {
    return false;
  }

  const now = Date.now();
  const lastCheckedAt = verificationState.lastCheckedAt?.getTime() ?? 0;
  const intervalMs =
    verificationState.hasEverVerified ||
    VERIFIED_DOMAIN_STATUSES.has(domain.status)
      ? DOMAIN_VERIFIED_RECHECK_MS
      : DOMAIN_UNVERIFIED_RECHECK_MS;

  if (!verificationState.lastCheckedAt) {
    return true;
  }

  return now - lastCheckedAt >= intervalMs;
}
