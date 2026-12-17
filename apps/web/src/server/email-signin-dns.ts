import { Resolver } from "node:dns/promises";
import { LRUCache } from "lru-cache";

function emptyAddressResult(error: { code?: string }) {
  if (error.code === "ENODATA" || error.code === "ENOTFOUND") return [];
  throw error;
}

async function lookupMailRoute(domain: string) {
  // One deadline for MX and its fallback. Cancel only this domain's queries.
  const resolver = new Resolver();
  const timer = setTimeout(() => resolver.cancel(), 1500);
  try {
    const mx = await resolver
      .resolveMx(domain)
      .catch((error: { code?: string }) => {
        if (error.code === "ENOTFOUND") return null;
        if (error.code === "ENODATA") return [];
        throw error;
      });
    if (mx === null) return false;
    if (mx.length) {
      // RFC 7505: a Null MX explicitly declines mail, even with A/AAAA records.
      return mx.some(({ exchange }) => exchange !== "" && exchange !== ".");
    }

    // RFC 5321 implicit MX: either address family can receive mail.
    const [ipv4, ipv6] = await Promise.allSettled([
      resolver.resolve4(domain).catch(emptyAddressResult),
      resolver.resolve6(domain).catch(emptyAddressResult),
    ]);
    if (ipv4.status === "rejected") throw ipv4.reason;
    if (ipv6.status === "rejected") throw ipv6.reason;
    return ipv4.value.length + ipv6.value.length > 0;
  } finally {
    clearTimeout(timer);
  }
}

const routes = new LRUCache<string, boolean>({
  max: 512,
  ttl: 10 * 60 * 1000,
  fetchMethod: lookupMailRoute,
});

export async function hasSignInMailRoute(domain: string) {
  try {
    return (await routes.fetch(domain)) !== false;
  } catch {
    // Timeouts and transient resolver errors must not be cached as refusals.
    return true;
  }
}
