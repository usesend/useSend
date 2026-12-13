import { createHash } from "crypto";
import { describe, expect, it, vi } from "vitest";
import { addSesNoTrackToUnsubscribeLinks } from "~/server/utils/ses-tracking-html";
import { isUnsubscribeLink } from "~/server/utils/unsubscribe-link";

vi.mock("~/env", () => ({
  env: {
    NEXTAUTH_URL: "https://app.example.com",
    NEXTAUTH_SECRET: "test-secret",
  },
}));

const hash = createHash("sha256")
  .update("contact-campaign-test-secret")
  .digest("hex");
const params = `id=contact-campaign&hash=${hash}`;
const link = `https://app.example.com/unsubscribe?${params}`;
const oneClick = `https://app.example.com/api/unsubscribe-oneclick?${params}`;

describe("isUnsubscribeLink", () => {
  it.each([link, oneClick])("recognizes %s", (url) => {
    expect(isUnsubscribeLink(url)).toBe(true);
  });

  it.each([
    "/docs/unsubscribe/setup",
    "/blog/unsubscribe",
    "/settings?unsubscribe=false",
    `/blog/unsubscribe?${params}`,
    `/unsubscribe/setup?${params}`,
    `/api/unsubscribe?${params}`,
    "/unsubscribe?id=contact-campaign",
    `/unsubscribe?hash=${hash}`,
    "/unsubscribe?id=contact-campaign&hash=invalid",
  ])("keeps %s trackable", (path) => {
    expect(isUnsubscribeLink(`https://app.example.com${path}`)).toBe(false);
  });

  it("requires the app origin", () => {
    expect(
      isUnsubscribeLink(link.replace("app.example.com", "other.example.com")),
    ).toBe(false);
  });
});

describe("addSesNoTrackToUnsubscribeLinks", () => {
  it("preserves markup and only marks real opt-out anchors once", () => {
    const escaped = link.replace("&", "&amp;");
    const html = `<!-- <a href="${link}"> -->
      <A title="a > b" href='${escaped}'>Leave</A>
      <a href="${oneClick}">Leave</a>
      <a data-href="${link}" href="/pricing">Pricing</a>`;
    const expected = html
      .replace("<A title", "<A ses:no-track title")
      .replace(`<a href="${oneClick}`, `<a ses:no-track href="${oneClick}`);
    expect(addSesNoTrackToUnsubscribeLinks(html)).toBe(expected);
    expect(addSesNoTrackToUnsubscribeLinks(expected)).toBe(expected);
  });
});
