import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("~/server/logger/log", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import {
  buildRangeSet,
  inRangeSet,
  refreshScannerIpRanges,
  scannerEngagementReason,
  scannerIpSource,
} from "~/server/utils/email-scanner-ips";

const PREFIXES_BY_ASN: Record<string, string[]> = {
  AS8075: ["40.92.0.0/15", "2a01:111::/32"],
  AS16509: ["52.95.0.0/16"],
  AS30031: ["205.139.110.0/24"],
  AS26211: ["148.163.128.0/19"],
};

describe("buildRangeSet / inRangeSet", () => {
  const set = buildRangeSet([
    "10.0.0.0/8",
    "10.1.0.0/16", // inside the /8, merged
    "192.0.2.0/24",
    "2001:db8:1234::/48",
    "2001:db8:ffff:1::/80", // narrower than /64, widened to its /64
    "not-a-cidr",
    "1.2.3.4/33",
  ]);

  it("matches IPv4 addresses inside a range", () => {
    expect(inRangeSet(set, "10.200.3.4")).toBe(true);
    expect(inRangeSet(set, "192.0.2.255")).toBe(true);
    expect(inRangeSet(set, "192.0.3.0")).toBe(false);
    expect(inRangeSet(set, "11.0.0.0")).toBe(false);
  });

  it("matches IPv6 addresses and IPv4-mapped IPv6", () => {
    expect(inRangeSet(set, "2001:db8:1234:abcd::1")).toBe(true);
    expect(inRangeSet(set, "2001:db8:ffff:1:ffff::1")).toBe(true);
    expect(inRangeSet(set, "2001:db8:1235::1")).toBe(false);
    expect(inRangeSet(set, "::ffff:192.0.2.10")).toBe(true);
  });

  it("returns false for anything that is not an IP", () => {
    expect(inRangeSet(set, "")).toBe(false);
    expect(inRangeSet(set, "unknown")).toBe(false);
  });
});

describe("scannerEngagementReason", () => {
  beforeAll(async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL) => {
        const url = new URL(String(input));
        if (url.hostname === "mask-api.icloud.com") {
          return new Response(
            "172.224.226.0/27,US,US-CA,Los Angeles,\n2a02:26f7:b3c0:4000::/64,US,US-CA,,\n",
          );
        }
        const asn = url.searchParams.get("resource") ?? "";
        return Response.json({
          data: {
            prefixes: (PREFIXES_BY_ASN[asn] ?? []).map((prefix) => ({
              prefix,
            })),
          },
        });
      }),
    );
    await refreshScannerIpRanges();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it("names the scanner network of an IP", () => {
    expect(scannerIpSource("40.93.1.1")).toBe("microsoft");
    expect(scannerIpSource("2a01:111:f400::5")).toBe("microsoft");
    expect(scannerIpSource("52.95.10.10")).toBe("aws");
    expect(scannerIpSource("205.139.110.7")).toBe("mimecast");
    expect(scannerIpSource("148.163.150.1")).toBe("proofpoint");
    expect(scannerIpSource("172.224.226.5")).toBe("apple_relay");
    expect(scannerIpSource("203.0.113.9")).toBeNull();
    expect(scannerIpSource(undefined)).toBeNull();
  });

  it("skips opens and clicks from link scanners", () => {
    expect(scannerEngagementReason("open", { ipAddress: "40.93.1.1" })).toBe(
      "microsoft",
    );
    expect(scannerEngagementReason("click", { ipAddress: "52.95.10.10" })).toBe(
      "aws",
    );
  });

  it("skips Apple relay opens but keeps Apple relay clicks", () => {
    expect(
      scannerEngagementReason("open", { ipAddress: "172.224.226.5" }),
    ).toBe("apple_relay");
    expect(
      scannerEngagementReason("click", { ipAddress: "172.224.226.5" }),
    ).toBeNull();
  });

  it("skips opens with Apple MPP's bare user agent", () => {
    expect(
      scannerEngagementReason("open", {
        ipAddress: "203.0.113.9",
        userAgent: "Mozilla/5.0",
      }),
    ).toBe("apple_mpp_user_agent");
    expect(
      scannerEngagementReason("click", {
        ipAddress: "203.0.113.9",
        userAgent: "Mozilla/5.0",
      }),
    ).toBeNull();
  });

  it("keeps opens from real mail clients and Gmail's image proxy", () => {
    expect(
      scannerEngagementReason("open", {
        ipAddress: "203.0.113.9",
        userAgent:
          "Mozilla/5.0 (Windows NT 5.1; rv:11.0) Gecko Firefox/11.0 (via ggpht.com GoogleImageProxy)",
      }),
    ).toBeNull();
  });
});
