import { BlockList, isIP } from "node:net";

// Cloudflare's published proxy ranges: https://www.cloudflare.com/ips-v4
// and https://www.cloudflare.com/ips-v6.
const cloudflare = new BlockList();
cloudflare.addSubnet("173.245.48.0", 20);
cloudflare.addSubnet("103.21.244.0", 22);
cloudflare.addSubnet("103.22.200.0", 22);
cloudflare.addSubnet("103.31.4.0", 22);
cloudflare.addSubnet("141.101.64.0", 18);
cloudflare.addSubnet("108.162.192.0", 18);
cloudflare.addSubnet("190.93.240.0", 20);
cloudflare.addSubnet("188.114.96.0", 20);
cloudflare.addSubnet("197.234.240.0", 22);
cloudflare.addSubnet("198.41.128.0", 17);
cloudflare.addSubnet("162.158.0.0", 15);
cloudflare.addSubnet("104.16.0.0", 13);
cloudflare.addSubnet("104.24.0.0", 14);
cloudflare.addSubnet("172.64.0.0", 13);
cloudflare.addSubnet("131.0.72.0", 22);
cloudflare.addSubnet("2400:cb00::", 32, "ipv6");
cloudflare.addSubnet("2606:4700::", 32, "ipv6");
cloudflare.addSubnet("2803:f800::", 32, "ipv6");
cloudflare.addSubnet("2405:b500::", 32, "ipv6");
cloudflare.addSubnet("2405:8100::", 32, "ipv6");
cloudflare.addSubnet("2a06:98c0::", 29, "ipv6");
cloudflare.addSubnet("2c0f:f248::", 32, "ipv6");

export function getClientIp(req: Request): string | null {
  const h = req.headers;
  // Railway sets X-Real-IP to its peer. Only a Cloudflare peer can vouch
  // for CF-Connecting-IP; direct requests can supply that header too.
  const real = h.get("x-real-ip")?.trim();
  const peer =
    real && isIP(real)
      ? real
      : h.get("x-forwarded-for")?.split(",").at(-1)?.trim();
  if (peer && isIP(peer)) {
    const client = h.get("cf-connecting-ip")?.trim();
    if (
      client &&
      isIP(client) &&
      cloudflare.check(peer, isIP(peer) === 6 ? "ipv6" : "ipv4")
    ) {
      return client;
    }
    return peer;
  }

  // Other reverse proxies used by self-hosted installations.
  const fallback =
    h.get("x-client-ip") ??
    h.get("true-client-ip") ??
    h.get("fastly-client-ip") ??
    h.get("x-cluster-client-ip");
  const ip = fallback?.split(",").at(-1)?.trim();
  if (ip && isIP(ip)) return ip;

  const forwarded = h.get("forwarded")?.split(",").at(-1);
  const raw = forwarded?.match(/(?:^|;)\s*for="?([^";]+)/i)?.[1]?.trim();
  if (!raw) return null;
  const address =
    raw.match(/^\[([^\]]+)\]/)?.[1] ?? raw.replace(/^([\d.]+):\d+$/, "$1");
  return isIP(address) ? address : null;
}
