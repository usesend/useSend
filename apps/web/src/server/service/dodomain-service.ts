import * as tldts from "tldts";
import type { Domain } from "@prisma/client";
import { env } from "~/env";
import { logger } from "~/server/logger/log";
import { buildDnsRecords } from "./domain-service";

const DODOMAIN_API_URL = "https://app.dodomain.io/api/v1/sessions";
const DODOMAIN_ORIGIN = "https://app.dodomain.io";
const REQUEST_TIMEOUT_MS = 10_000;

type DodomainRecord = {
  type: "MX" | "TXT";
  host: string;
  value: string;
  priority?: number;
};

export class DodomainError extends Error {
  readonly code: "NOT_CONFIGURED" | "QUOTA" | "RATE_LIMITED" | "FAILED";

  constructor(message: string, code: DodomainError["code"]) {
    super(message);
    this.name = "DodomainError";
    this.code = code;
  }
}

function isDodomainUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    return new URL(value).origin === DODOMAIN_ORIGIN;
  } catch {
    return false;
  }
}

export function isDodomainConfigured() {
  return !!env.DODOMAIN_SECRET_KEY;
}

/**
 * The domain and records doDomain is asked to set up. Only what SES needs to
 * verify the domain is sent (MX, DKIM and SPF). The optional DMARC record is
 * left out so it can't keep the hosted page from reading "connected".
 */
export function buildDodomainSessionBody(
  domain: Domain,
  returnUrl: string,
): { domain: string; records: DodomainRecord[]; returnUrl: string } {
  const baseDomain = tldts.getDomain(domain.name) ?? domain.name;

  const records: DodomainRecord[] = buildDnsRecords(domain)
    .filter((record) => !record.recommended)
    .map((record) => ({
      type: record.type,
      host: record.name,
      value: record.value,
      ...(record.type === "MX" ? { priority: Number(record.priority) } : {}),
    }));

  return { domain: baseDomain, records, returnUrl };
}

/**
 * Creates a doDomain connect session for a domain and returns the URL of the
 * hosted setup page. The secret key stays on the server.
 */
export async function createDodomainSession(domain: Domain, returnUrl: string) {
  const secretKey = env.DODOMAIN_SECRET_KEY;

  if (!secretKey) {
    throw new DodomainError("doDomain is not configured", "NOT_CONFIGURED");
  }

  let response: Response;
  try {
    response = await fetch(DODOMAIN_API_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(buildDodomainSessionBody(domain, returnUrl)),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    logger.error(
      { err: error instanceof Error ? error.name : "unknown" },
      "doDomain session request failed",
    );
    throw new DodomainError("Could not reach doDomain", "FAILED");
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as {
      error?: unknown;
    } | null;
    logger.error(
      {
        status: response.status,
        code: typeof body?.error === "string" ? body.error : undefined,
      },
      "doDomain session request rejected",
    );

    if (response.status === 402) {
      throw new DodomainError(
        "The doDomain plan limit has been reached",
        "QUOTA",
      );
    }
    if (response.status === 429) {
      throw new DodomainError(
        "doDomain is rate limiting requests, try again shortly",
        "RATE_LIMITED",
      );
    }
    if (response.status === 401 || response.status === 403) {
      throw new DodomainError("doDomain rejected the secret key", "FAILED");
    }
    throw new DodomainError("doDomain could not set up this domain", "FAILED");
  }

  const data = (await response.json().catch(() => null)) as {
    connectUrl?: unknown;
  } | null;

  const connectUrl = data?.connectUrl;

  if (!isDodomainUrl(connectUrl)) {
    logger.error("doDomain returned an unexpected connect URL");
    throw new DodomainError(
      "doDomain returned an unexpected response",
      "FAILED",
    );
  }

  return { connectUrl };
}
