import { createHash } from "crypto";
import { env } from "~/env";

export function createUnsubscribeUrl(id: string, oneClick = false): string {
  const path = oneClick ? "/api/unsubscribe-oneclick" : "/unsubscribe";
  const hash = createHash("sha256")
    .update(`${id}-${env.NEXTAUTH_SECRET}`)
    .digest("hex");
  return `${env.NEXTAUTH_URL}${path}?id=${id}&hash=${hash}`;
}

/** Only exempt the exact signed URLs generated for campaign messages. */
export function isUnsubscribeLink(link: string | undefined): boolean {
  if (!link?.includes("unsubscribe")) {
    return false;
  }
  try {
    const id = new URL(link).searchParams.get("id");
    if (!id || !/^[^-]+-[^-]/.test(id)) return false;
    return (
      link === createUnsubscribeUrl(id) ||
      link === createUnsubscribeUrl(id, true)
    );
  } catch {
    return false;
  }
}
