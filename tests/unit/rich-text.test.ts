import { describe, it, expect } from "vitest";
import {
  RICH_MARKER,
  descriptionText,
  editableDescription,
  renderableDescription,
  sanitizeRichText,
  storedDescription,
} from "@/domain/rich-text";

/**
 * The allow-list, tested as a specification of what a host may put in front of
 * a guest. Every guest holding an invitation link renders this HTML with no
 * account and no choice, so the interesting assertions are the negative ones.
 */
describe("sanitizing a host's rich text", () => {
  it("drops a script tag and the code inside it", () => {
    const clean = sanitizeRichText(
      "<p>Bring a dish.</p><script>alert(document.cookie)</script>",
    );
    expect(clean).toContain("Bring a dish.");
    expect(clean).not.toContain("script");
    expect(clean).not.toContain("alert");
  });

  it("drops an event-handler attribute and keeps the element's words", () => {
    const clean = sanitizeRichText(
      `<p onclick="steal()">Tap here</p><strong onmouseover="steal()">now</strong>`,
    );
    expect(clean).toContain("Tap here");
    expect(clean).toContain("<strong>now</strong>");
    expect(clean).not.toContain("onclick");
    expect(clean).not.toContain("onmouseover");
    expect(clean).not.toContain("steal");
  });

  it("drops a javascript: href and leaves the link text readable", () => {
    const clean = sanitizeRichText(
      `<a href="javascript:alert(1)">Directions</a>`,
    );
    expect(clean).toContain("Directions");
    expect(clean.toLowerCase()).not.toContain("javascript");
    expect(clean).not.toContain("alert");
  });

  /**
   * The same three attacks, dressed up. A block-list is a list of the attacks
   * its author thought of, so these are here to show the allow-list does not
   * depend on recognising any of them.
   */
  it.each([
    ["uppercase and padded scheme", `<a href=" JaVaScRiPt:alert(1)">x</a>`],
    ["tab inside the scheme", `<a href="java\tscript:alert(1)">x</a>`],
    ["entity-encoded scheme", `<a href="&#106;avascript:alert(1)">x</a>`],
    [
      "data: url carrying a document",
      `<a href="data:text/html,<script>1</script>">x</a>`,
    ],
    ["protocol-relative host", `<a href="//evil.example/pay">x</a>`],
  ])("gives no href to a link using a %s", (_name, markup) => {
    expect(sanitizeRichText(markup)).not.toContain("href");
  });

  it.each([
    ["an image with an error handler", `<img src="x" onerror="steal()">`],
    ["an iframe", `<iframe src="https://evil.example"></iframe>`],
    ["an svg with script inside", `<svg><script>steal()</script></svg>`],
    [
      "a form that re-posts the guest",
      `<form action="https://evil.example"><input name="a"></form>`,
    ],
    ["an inline style sheet", `<style>body{display:none}</style>`],
    [
      "a meta refresh",
      `<meta http-equiv="refresh" content="0;url=https://evil.example">`,
    ],
  ])("removes %s entirely", (_name, markup) => {
    const clean = sanitizeRichText(markup);
    expect(clean).not.toContain("<");
    expect(clean).not.toContain("steal");
    expect(clean).not.toContain("evil.example");
  });

  it("keeps a style or class attribute off an element it does allow", () => {
    const clean = sanitizeRichText(
      `<p style="position:fixed;inset:0" class="overlay" id="rsvp-refusal">Hello</p>`,
    );
    expect(clean).toBe("<p>Hello</p>");
  });
});

describe("the formatting a host is allowed to keep", () => {
  it("keeps bold, italic, paragraphs and line breaks", () => {
    const clean = sanitizeRichText(
      "<p>Bring a <strong>dish</strong> and an <em>appetite</em>.<br />Parking is free.</p>",
    );
    expect(clean).toBe(
      "<p>Bring a <strong>dish</strong> and an <em>appetite</em>.<br />Parking is free.</p>",
    );
  });

  it("keeps bulleted and numbered lists", () => {
    expect(sanitizeRichText("<ul><li>Food</li><li>Music</li></ul>")).toBe(
      "<ul><li>Food</li><li>Music</li></ul>",
    );
    expect(sanitizeRichText("<ol><li>Arrive</li><li>Eat</li></ol>")).toBe(
      "<ol><li>Arrive</li><li>Eat</li></ol>",
    );
  });

  it("keeps an http link, opened in a new tab with the opener severed", () => {
    const clean = sanitizeRichText(
      `<a href="https://maps.example/oak">Directions</a>`,
    );
    expect(clean).toContain(`href="https://maps.example/oak"`);
    expect(clean).toContain(`target="_blank"`);
    expect(clean).toContain("noopener");
    expect(clean).toContain("noreferrer");
  });

  it.each(["mailto:host@example.com", "tel:+15125550143"])(
    "keeps a %s link, so a guest can reach the host",
    (href) => {
      expect(sanitizeRichText(`<a href="${href}">Ask</a>`)).toContain(
        `href="${href}"`,
      );
    },
  );

  /**
   * The invitation page owns the only `<h1>` — the event's title. A host's own
   * `<h1>` would be a second one and a host's `<h3>` would skip a level, and
   * KAN-22's audit checks `heading-order`. Flattening every level to `h2`
   * makes the outline correct by construction.
   */
  it.each(["h1", "h2", "h3", "h4", "h5", "h6"])(
    "flattens a host's %s to an h2, so the page's outline cannot break",
    (tag) => {
      expect(sanitizeRichText(`<${tag}>Menu</${tag}>`)).toBe("<h2>Menu</h2>");
    },
  );

  /**
   * Sanitising on the way in and again on the way out is only safe if the
   * second pass is a no-op. If it were not, a description would decay a little
   * every time it was saved.
   */
  it("is idempotent, which is what makes sanitising twice safe", () => {
    const once = sanitizeRichText(
      `<h3>Menu</h3><p>A <strong>feast</strong>.</p><ul><li>Dal</li></ul><a href="https://x.example">map</a>`,
    );
    expect(sanitizeRichText(once)).toBe(once);
  });

  /**
   * The marker is a comment, so this is what stops a host putting one in the
   * middle of a stored value: no comment survives the allow-list.
   */
  it("keeps no comment, marker-shaped or otherwise", () => {
    expect(sanitizeRichText(`<p>Hi</p><!--rsvp:rich--><!--[if IE]><p>x</p><![endif]-->`)).toBe(
      "<p>Hi</p>",
    );
  });

  it("escapes a stray angle bracket rather than inventing a tag", () => {
    expect(sanitizeRichText("<p>Bring &lt;3 and 6 &amp; 7</p>")).toBe(
      "<p>Bring &lt;3 and 6 &amp; 7</p>",
    );
  });
});

describe("telling plain text written before this ticket from rich content", () => {
  it("renders an unmarked description as plain text, never as HTML", () => {
    const legacy = "Food from 6, fireworks at 8.";
    expect(renderableDescription(legacy)).toEqual({
      kind: "plain",
      text: legacy,
    });
  });

  /**
   * The point of the marker. A row that predates this ticket and happens to
   * contain markup — a host who typed it into the old plain box — is still
   * text, and is escaped rather than executed.
   */
  it("renders unmarked markup as the text it is, not as markup", () => {
    const legacy = "<script>alert(1)</script> Bring a dish";
    expect(renderableDescription(legacy)).toEqual({
      kind: "plain",
      text: legacy,
    });
  });

  it("renders a marked description as rich HTML", () => {
    expect(
      renderableDescription(`${RICH_MARKER}<p>A <em>feast</em>.</p>`),
    ).toEqual({ kind: "rich", html: "<p>A <em>feast</em>.</p>" });
  });

  /**
   * The second pass. This row never went through `storedDescription` — it is
   * what a direct SQL write, a seed script or a future forgetful code path
   * would leave behind — and it is still neutralised before display.
   */
  it("sanitises a marked description again on the way out", () => {
    const smuggled = `${RICH_MARKER}<p onclick="steal()">Hi</p><script>steal()</script>`;
    expect(renderableDescription(smuggled)).toEqual({
      kind: "rich",
      html: "<p>Hi</p>",
    });
  });

  it.each([null, undefined, "", "   "])(
    "treats %p as no description at all",
    (stored) => {
      expect(renderableDescription(stored)).toBeNull();
    },
  );

  it("treats markup with no words in it as no description", () => {
    expect(renderableDescription(`${RICH_MARKER}<p><br /></p>`)).toBeNull();
  });
});

describe("storing what a host submitted", () => {
  it("stores a plain-text box verbatim, with no marker", () => {
    const stored = storedDescription("Food from 6.\nFireworks at 8.", "text");
    expect(stored).toBe("Food from 6.\nFireworks at 8.");
    expect(renderableDescription(stored)).toEqual({
      kind: "plain",
      text: "Food from 6.\nFireworks at 8.",
    });
  });

  /**
   * A host with no JavaScript types prose into a textarea. If that were stored
   * as HTML, their `<3` would vanish and their angle brackets would be markup.
   */
  it("does not treat a plain-text box as HTML, even when it contains markup", () => {
    expect(storedDescription("<b>shouty</b>", "text")).toBe("<b>shouty</b>");
    expect(
      renderableDescription(storedDescription("<b>shouty</b>", "text")),
    ).toEqual({ kind: "plain", text: "<b>shouty</b>" });
  });

  it("sanitises before storage, so the column never holds a script tag", () => {
    const stored = storedDescription(
      `<p>Bring a dish</p><script>steal()</script><a href="javascript:steal()">x</a>`,
      "html",
    );
    expect(stored).not.toContain("script");
    expect(stored).not.toContain("steal");
    expect(stored).toContain(RICH_MARKER);
    expect(stored).toContain("Bring a dish");
  });

  /**
   * A crafted POST can claim `html` for anything. That costs nothing: claiming
   * `html` only buys a trip through the allow-list. The dangerous direction —
   * a value claiming to be text and then rendered as HTML — does not exist.
   */
  it("is safe when a crafted post claims html for an attack", () => {
    const stored = storedDescription(`<img src=x onerror="steal()">`, "html");
    expect(stored).toBeNull();
  });

  it.each([null, "", "   ", "<p><br /></p>"])(
    "stores %p as no description rather than empty markup",
    (body) => {
      expect(
        storedDescription(body, body === null ? "text" : "html"),
      ).toBeNull();
    },
  );

  it("does not let a host smuggle a second marker into the body", () => {
    const stored = storedDescription(`${RICH_MARKER}<p>Hi</p>`, "html");
    expect(stored).toBe(`${RICH_MARKER}<p>Hi</p>`);
  });
});

describe("the host's own words, without the formatting", () => {
  it("is what the length limit is measured against", () => {
    expect(
      descriptionText(
        `${RICH_MARKER}<h2>Menu</h2><p>Dal and <strong>rice</strong>.</p>`,
      ),
    ).toContain("Dal and rice.");
  });

  it("gives plain text back as itself", () => {
    expect(descriptionText("Food from 6.")).toBe("Food from 6.");
  });

  it("unescapes entities, so a host's angle bracket counts as one character", () => {
    expect(descriptionText(`${RICH_MARKER}<p>6 &amp; 7</p>`)).toBe("6 & 7");
  });
});

describe("the description a host edits", () => {
  it("hands plain text back as a plain-text box", () => {
    expect(editableDescription("Food from 6.")).toEqual({
      body: "Food from 6.",
      format: "text",
    });
  });

  /** The marker is ours, not something a host should ever have to look at. */
  it("hands rich content back as markup with no marker in it", () => {
    expect(editableDescription(`${RICH_MARKER}<p>Hi</p>`)).toEqual({
      body: "<p>Hi</p>",
      format: "html",
    });
  });

  it.each([null, undefined])("starts an empty box for %p", (stored) => {
    expect(editableDescription(stored)).toEqual({ body: "", format: "text" });
  });
});
