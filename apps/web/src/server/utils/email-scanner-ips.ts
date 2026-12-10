import { isIP } from "net";
import { logger } from "~/server/logger/log";

/**
 * Opens and clicks that come from a machine rather than the recipient.
 *
 * - apple_relay: Apple Mail Privacy Protection loads every email's images
 *   through Apple's relay as it arrives. Apple publishes the egress ranges.
 * - microsoft / aws / mimecast / proofpoint: link scanners (Microsoft Defender
 *   Safe Links, Barracuda and others hosted on AWS, Mimecast, Proofpoint)
 *   open every link from their datacenters. Ranges are the prefixes each
 *   company announces, read from RIPEstat by AS number.
 *
 * Lists load in the background on first use and every 12 h; an event never
 * waits on them (until loaded, nothing matches). Each list is merged into
 * sorted numeric ranges and looked up by binary search. IPv6 compares the top
 * 64 bits; a narrower prefix is widened to its /64.
 */

export type ScannerIpSource =
  "apple_relay" | "microsoft" | "aws" | "mimecast" | "proofpoint";

export type ScannerReason = ScannerIpSource | "apple_mpp_user_agent";

const APPLE_RELAY_RANGES_URL =
  "https://mask-api.icloud.com/egress-ip-ranges.csv";
const RIPESTAT_PREFIXES_URL =
  "https://stat.ripe.net/data/announced-prefixes/data.json";

const ASNS: Record<Exclude<ScannerIpSource, "apple_relay">, number[]> = {
  microsoft: [8075, 8068],
  aws: [16509, 14618], // also Barracuda's email scanners
  mimecast: [30031, 42427, 37235],
  proofpoint: [26211, 22843, 13916],
};

const SOURCES = Object.freeze([
  "apple_relay",
  "microsoft",
  "aws",
  "mimecast",
  "proofpoint",
] as const satisfies readonly ScannerIpSource[]);

const REFRESH_MS = 12 * 60 * 60 * 1000;
const RETRY_MS = 30 * 60 * 1000;
const FETCH_TIMEOUT_MS = 30_000;

type Ranges = { starts: BigUint64Array; ends: BigUint64Array };
export type RangeSet = { v4: Ranges; v6: Ranges };

const EMPTY_RANGES: Ranges = {
  starts: new BigUint64Array(0),
  ends: new BigUint64Array(0),
};
const EMPTY: RangeSet = { v4: EMPTY_RANGES, v6: EMPTY_RANGES };

const sets: Record<ScannerIpSource, RangeSet> = {
  apple_relay: EMPTY,
  microsoft: EMPTY,
  aws: EMPTY,
  mimecast: EMPTY,
  proofpoint: EMPTY,
};
const loadedAt: Record<ScannerIpSource, number> = {
  apple_relay: 0,
  microsoft: 0,
  aws: 0,
  mimecast: 0,
  proofpoint: 0,
};
let lastAttemptAt = 0;
let refreshing: Promise<void> | null = null;

function ipv4ToBig(ip: string): bigint {
  return ip
    .split(".")
    .reduce((n, part) => (n << 8n) | BigInt(Number(part)), 0n);
}

/** Top 64 bits of an IPv6 address (handles `::` and an embedded IPv4 tail). */
function ipv6Top64(ip: string): bigint {
  let text = ip.toLowerCase().split("%")[0] ?? "";
  const tail = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (tail?.[1]) {
    const n = ipv4ToBig(tail[1]);
    text =
      text.slice(0, -tail[1].length) +
      `${(n >> 16n).toString(16)}:${(n & 0xffffn).toString(16)}`;
  }
  const [head, rest] = text.split("::");
  const headParts = head ? head.split(":") : [];
  const restParts = rest ? rest.split(":") : [];
  const groups =
    rest !== undefined
      ? [
          ...headParts,
          ...Array<string>(8 - headParts.length - restParts.length).fill("0"),
          ...restParts,
        ]
      : headParts;
  return groups
    .slice(0, 4)
    .reduce((n, g) => (n << 16n) | BigInt(parseInt(g || "0", 16)), 0n);
}

function toSortedRanges(list: [bigint, bigint][]): Ranges {
  list.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  // Merge overlapping/adjacent ranges so a binary search on starts is exact.
  const merged: [bigint, bigint][] = [];
  for (const r of list) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1] + 1n) {
      if (r[1] > last[1]) last[1] = r[1];
    } else merged.push([r[0], r[1]]);
  }
  return {
    starts: BigUint64Array.from(merged.map((r) => r[0])),
    ends: BigUint64Array.from(merged.map((r) => r[1])),
  };
}

/** Builds a range set from CIDR strings; anything unparseable is skipped. */
export function buildRangeSet(cidrs: Iterable<string>): RangeSet {
  const four: [bigint, bigint][] = [];
  const six: [bigint, bigint][] = [];
  for (const cidr of cidrs) {
    const [addr = "", bitsText] = cidr.trim().split("/");
    const bits = Number(bitsText);
    if (!bitsText || !Number.isInteger(bits)) continue;
    const family = isIP(addr);
    if (family === 4 && bits >= 0 && bits <= 32) {
      const size = 32n - BigInt(bits);
      const start = (ipv4ToBig(addr) >> size) << size;
      four.push([start, start + (1n << size) - 1n]);
    } else if (family === 6 && bits >= 0 && bits <= 128) {
      const size = 64n - BigInt(Math.min(bits, 64));
      const start = (ipv6Top64(addr) >> size) << size;
      six.push([start, start + (1n << size) - 1n]);
    }
  }
  return { v4: toSortedRanges(four), v6: toSortedRanges(six) };
}

function inRanges(r: Ranges, n: bigint): boolean {
  let lo = 0;
  let hi = r.starts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (r.starts[mid]! <= n) {
      if (n <= r.ends[mid]!) return true;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return false;
}

export function inRangeSet(set: RangeSet, ip: string): boolean {
  const addr = ip.trim();
  try {
    const family = isIP(addr);
    if (family === 4) return inRanges(set.v4, ipv4ToBig(addr));
    if (family === 6) {
      const mapped = addr.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
      return mapped?.[1]
        ? inRanges(set.v4, ipv4ToBig(mapped[1]))
        : inRanges(set.v6, ipv6Top64(addr));
    }
  } catch {
    return false;
  }
  return false;
}

async function fetchAppleRelayCidrs(): Promise<string[]> {
  const res = await fetch(APPLE_RELAY_RANGES_URL, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Apple relay ranges HTTP ${res.status}`);
  return (await res.text())
    .split(/\r?\n/)
    .map((line) => line.split(",")[0] ?? "");
}

async function fetchAsnCidrs(asns: number[]): Promise<string[]> {
  const lists = await Promise.all(
    asns.map(async (asn) => {
      const url = `${RIPESTAT_PREFIXES_URL}?resource=AS${asn}&sourceapp=usesend`;
      const res = await fetch(url, {
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
      if (!res.ok) throw new Error(`RIPEstat AS${asn} HTTP ${res.status}`);
      const body = (await res.json()) as {
        data?: { prefixes?: { prefix?: string }[] };
      };
      return (body.data?.prefixes ?? []).map((p) => p.prefix ?? "");
    }),
  );
  return lists.flat();
}

async function load(source: ScannerIpSource): Promise<void> {
  try {
    const cidrs =
      source === "apple_relay"
        ? await fetchAppleRelayCidrs()
        : await fetchAsnCidrs(ASNS[source]);
    const set = buildRangeSet(cidrs);
    // Keep the previous list if a source comes back empty.
    if (set.v4.starts.length + set.v6.starts.length > 0) {
      sets[source] = set;
      loadedAt[source] = Date.now();
    }
  } catch (error) {
    logger.warn(
      { source, err: error instanceof Error ? error.message : String(error) },
      "[EmailScannerIps]: Could not refresh IP ranges",
    );
  }
}

export function refreshScannerIpRanges(): Promise<void> {
  if (refreshing) return refreshing;
  if (Date.now() - lastAttemptAt < RETRY_MS) return Promise.resolve();
  lastAttemptAt = Date.now();
  refreshing = Promise.all(SOURCES.map(load))
    .then(() => undefined)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

/** Which scanner network the IP belongs to, or null. Never waits on a download. */
export function scannerIpSource(
  ip: string | undefined | null,
): ScannerIpSource | null {
  const now = Date.now();
  if (SOURCES.some((s) => now - loadedAt[s] > REFRESH_MS)) {
    void refreshScannerIpRanges();
  }
  if (!ip) return null;
  for (const source of SOURCES) {
    if (inRangeSet(sets[source], ip)) return source;
  }
  return null;
}

/**
 * Why an open or click came from a machine rather than the recipient, or null.
 *
 * Apple's relay also carries real Safari users (iCloud Private Relay), so only
 * an open from it counts as Mail Privacy Protection; a click from it may be the
 * recipient. An open with the bare "Mozilla/5.0" user agent is also MPP.
 *
 * Gmail's image proxy (GoogleImageProxy) is not filtered: it fetches when the
 * recipient opens the email.
 */
export function scannerEngagementReason(
  kind: "open" | "click",
  client: { ipAddress?: string | null; userAgent?: string | null },
): ScannerReason | null {
  const source = scannerIpSource(client.ipAddress);
  if (source && !(source === "apple_relay" && kind === "click")) return source;
  if (
    kind === "open" &&
    client.userAgent?.trim().toLowerCase() === "mozilla/5.0"
  ) {
    return "apple_mpp_user_agent";
  }
  return null;
}
