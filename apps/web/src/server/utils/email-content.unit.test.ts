import { describe, expect, it } from "vitest";
import {
  addCampaignPreview,
  escapeHtml,
  toPlainHtml,
} from "~/server/utils/email-content";

describe("addCampaignPreview", () => {
  it("pads the unescaped preview length inside the hidden div", () => {
    const html = addCampaignPreview("<body>Hello</body>", "<&>");
    const padding = "\u00a0\u200c\u200b\u200d\u200e\u200f\ufeff".repeat(147);
    expect(html).toContain(`>&lt;&amp;&gt;${padding}</div>Hello</body>`);
  });

  it.each([150, 151])(
    "keeps a %i-character preview intact without padding",
    (length) => {
      const text = "a".repeat(length);
      expect(addCampaignPreview("Hello", text)).toContain(
        `>${text}</div>Hello`,
      );
    },
  );

  it("skips blank previews", () => {
    expect(addCampaignPreview("Hello", "  ")).toBe("Hello");
  });
});

describe("email-content utils", () => {
  it("escapes unsafe HTML characters", () => {
    const value = `<script>alert('x') & "y"</script>`;
    expect(escapeHtml(value)).toBe(
      "&lt;script&gt;alert(&#39;x&#39;) &amp; &quot;y&quot;&lt;/script&gt;",
    );
  });

  it("wraps plain text into preformatted safe html", () => {
    const result = toPlainHtml("Line 1\nLine <2>");
    expect(result).toContain("<pre");
    expect(result).toContain("Line 1");
    expect(result).toContain("Line &lt;2&gt;");
  });
});
