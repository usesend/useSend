import { describe, expect, it } from "vitest";
import { addSesNoTrackToUnsubscribeLinks } from "~/server/utils/ses-tracking-html";

describe("addSesNoTrackToUnsubscribeLinks", () => {
  it("adds ses:no-track to unsubscribe anchors", () => {
    const html =
      '<p><a href="https://app.example.com/api/unsubscribe?id=1&hash=x">Unsub</a></p>';
    const out = addSesNoTrackToUnsubscribeLinks(html);
    expect(out).toContain("ses:no-track");
    expect(out).toBe(
      '<p><a ses:no-track href="https://app.example.com/api/unsubscribe?id=1&hash=x">Unsub</a></p>',
    );
  });

  it("does not duplicate ses:no-track", () => {
    const html =
      '<a ses:no-track href="https://app.example.com/unsubscribe">x</a>';
    expect(addSesNoTrackToUnsubscribeLinks(html)).toBe(html);
  });

  it("leaves non-unsubscribe links unchanged", () => {
    const html =
      '<a data-href="/unsubscribe" href="/blog/unsubscribe-guide">Unsubscribe</a>';
    expect(addSesNoTrackToUnsubscribeLinks(html)).toBe(html);
  });

  it("preserves markup and only marks real anchors once", () => {
    const html = `<!-- <a href="/unsubscribe"> -->
      <A title="a > b" href='/unsubscribe'>Leave</A>
      <a href="/preferences?id=1&amp;action=unsubscribe">Leave</a>
      <a href="/pricing">Pricing</a>`;
    const expected = html
      .replace("<A title", "<A ses:no-track title")
      .replace('<a href="/preferences', '<a ses:no-track href="/preferences');
    expect(addSesNoTrackToUnsubscribeLinks(html)).toBe(expected);
    expect(addSesNoTrackToUnsubscribeLinks(expected)).toBe(expected);
  });

  it("handles mixed-case unsubscribe in href", () => {
    const html = '<a href="https://app.example.com/api/Unsubscribe?id=1">x</a>';
    const out = addSesNoTrackToUnsubscribeLinks(html);
    expect(out).toContain("ses:no-track");
  });
});
