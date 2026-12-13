/** Recognize opt-out destinations across origins, not articles or referral tags mentioning unsubscribe. */
export function isUnsubscribeLink(link: string | undefined): boolean {
  if (!link || !/unsubscribe/i.test(link)) {
    return false;
  }
  try {
    const url = new URL(link, "https://example.invalid");
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    if (/\/unsubscribe(?:-oneclick)?(?:\/|$)/i.test(url.pathname)) return true;

    for (const [key, value] of url.searchParams) {
      if (
        /^unsubscribe$/i.test(key) ||
        (/^action$/i.test(key) && /^unsubscribe$/i.test(value))
      ) {
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}
