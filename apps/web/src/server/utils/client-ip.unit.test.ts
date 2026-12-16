import { describe, expect, it } from "vitest";
import { getClientIp } from "~/server/utils/client-ip";

function clientIp(headers: Record<string, string>) {
  return getClientIp(new Request("https://app.example.com", { headers }));
}

describe("getClientIp", () => {
  it("uses the same visitor IP across Cloudflare edges", () => {
    for (const peer of ["104.21.5.156", "172.67.133.136", "162.159.1.2"]) {
      expect(
        clientIp({
          "x-real-ip": peer,
          "cf-connecting-ip": "192.0.2.1",
        }),
      ).toBe("192.0.2.1");
    }
  });

  it("uses the Railway peer when a direct request claims to be from Cloudflare", () => {
    expect(
      clientIp({
        "x-real-ip": "203.0.113.42",
        "x-forwarded-for": "104.21.5.156",
        "cf-connecting-ip": "192.0.2.1",
      }),
    ).toBe("203.0.113.42");
    expect(clientIp({ "cf-connecting-ip": "192.0.2.1" })).toBeNull();
  });

  it("checks the last forwarded peer and supports IPv6", () => {
    expect(
      clientIp({
        "x-forwarded-for": "192.0.2.1, 2606:4700:3035::6815:4f95",
        "cf-connecting-ip": "2001:db8::1",
      }),
    ).toBe("2001:db8::1");
    expect(
      clientIp({
        "x-forwarded-for": "104.21.5.156, 2001:db8::2",
        "cf-connecting-ip": "192.0.2.1",
      }),
    ).toBe("2001:db8::2");
  });

  it("falls back to the edge for an invalid visitor address", () => {
    expect(
      clientIp({
        "x-real-ip": "104.21.5.156",
        "cf-connecting-ip": "192.0.2.1, 192.0.2.2",
      }),
    ).toBe("104.21.5.156");
  });

  it("retains the Forwarded fallback for self-hosted proxies", () => {
    expect(clientIp({ forwarded: 'for="[2001:db8::2]:1234"' })).toBe(
      "2001:db8::2",
    );
  });
});
