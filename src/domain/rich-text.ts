import sanitizeHtml from "sanitize-html";

/**
 * The host's description, and the one place in this product where one person's
 * markup is rendered to everybody else.
 *
 * A guest holding an invitation link has no account, no session and no choice:
 * they open the link and the browser renders whatever is in that column. So
 * this module is not a formatting convenience, it is the boundary that stops a
 * host — or anybody who gets a write into that column — from running script in
 * every guest's browser.
 *
 * Three rules it keeps:
 *
 *   1. **Allow-list, never block-list.** `sanitize-html` parses the markup
 *      with htmlparser2 and re-serialises only the tags and attributes named
 *      below. Everything else is gone because it was never copied across, not
 *      because somebody remembered to remove it. A block-list is a list of the
 *      attacks its author had thought of.
 *   2. **Sanitise twice.** Once in `storedDescription`, before the string ever
 *      reaches the column, and again in `describedEvent` before it is handed
 *      to `dangerouslySetInnerHTML`. The second pass is not redundant: it is
 *      what protects guests from rows that were written before this module
 *      existed, by a direct SQL write, by a seed script, or by a future code
 *      path that forgets the first pass.
 *   3. **No ambient HTML.** A description is plain text unless it is explicitly
 *      marked as rich (see `RICH_MARKER`). Treating the plain text already in
 *      the column as HTML would be its own small security event.
 *
 * ## Plain text written before this ticket
 *
 * The column is `text` and has held plain prose since KAN-4. There is no
 * migration in this wave, so the format cannot be recorded in a column of its
 * own. Instead a rich description is stored with a leading marker comment and
 * a description without that marker is plain text, escaped by React exactly as
 * it is today. The default is therefore the safe one: anything unrecognised,
 * including every row that predates this code, renders as text. A host who
 * types the marker by hand into the plain box only opts their own description
 * into being sanitised as HTML, which is not an escalation.
 */

/**
 * The prefix that says "the rest of this column is HTML".
 *
 * A comment, so that if a row ever reaches a browser unsanitised through some
 * path nobody thought of, the marker itself renders as nothing rather than as
 * stray text in the middle of an invitation.
 */
export const RICH_MARKER = "<!--rsvp:rich-->";

/**
 * The heading a host's heading becomes.
 *
 * The invitation page owns its own `<h1>` — the event's title — and had an
 * accessibility pass (KAN-22) that the heading outline is part of. A host
 * writing their own `<h1>` would put two first-level headings on the page, and
 * a host whose first heading was an `<h3>` would skip a level, which is a
 * `heading-order` violation either way.
 *
 * So the allow-list does not permit a level at all: every heading a host
 * writes, whatever level the editor emitted, becomes an `<h2>`. The outline is
 * then `h1` (the title) followed by any number of `h2`s, which is correct by
 * construction rather than by the host's good judgement. The cost is that a
 * host cannot nest sub-headings inside their description; for a paragraph of
 * party details that is not a loss worth a WCAG violation.
 */
const HEADING = "h2";

/**
 * What a host may write.
 *
 * Bold, italic, headings, bulleted and numbered lists, links and paragraphs —
 * the ticket's list and nothing beyond it. Notably absent, each on purpose:
 *
 *   - `img`, `iframe`, `object`, `embed`, `svg` — remote content and script
 *     hosts. The flyer upload is the sanctioned way to put a picture on an
 *     invitation, and it has its own field.
 *   - `style` and `class` attributes — `globals.css` is the only file in this
 *     app allowed to name a colour, and a host's inline `style` would also be
 *     a way to cover the page with an invisible overlay over the RSVP form.
 *   - `id` — a host could otherwise collide with the ids the page's own
 *     `aria-describedby` wiring depends on.
 *   - every `on*` attribute — not listed, so never copied across.
 */
const ALLOWED_TAGS = [
  "p",
  "br",
  HEADING,
  "strong",
  "b",
  "em",
  "i",
  "ul",
  "ol",
  "li",
  "a",
] as const;

const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [...ALLOWED_TAGS],

  /**
   * Only `a` carries an attribute at all.
   *
   * `target` and `rel` are listed because the attribute filter runs *after*
   * `transformTags`, so an attribute the transform below adds has to be
   * allowed or it is dropped again. Listing them does not let a host choose
   * them: the transform spreads the host's attributes first and then writes
   * its own over the top, so whatever they supplied is overwritten.
   */
  allowedAttributes: { a: ["href", "target", "rel"] },

  /**
   * The schemes a link may use. `javascript:` is not here, nor is `data:`
   * (which can carry an HTML document) nor `vbscript:`; a link using any of
   * them loses its `href` and renders as the text the host typed.
   *
   * `allowProtocolRelative: false` closes `//evil.example`, which is a scheme
   * the browser fills in and this list would otherwise never see.
   */
  allowedSchemes: ["http", "https", "mailto", "tel"],
  allowedSchemesAppliedToAttributes: ["href"],
  allowProtocolRelative: false,

  /**
   * A disallowed tag's *text* is kept — a host who pasted a `<div>` of party
   * details should not lose the details — but `script`, `style` and friends
   * are `nonTextTags` in sanitize-html, so their contents go with them. That
   * is the difference between dropping a `<script>` tag and dropping the code
   * it contained.
   */
  disallowedTagsMode: "discard",

  /*
   * There is no option here for comments because `sanitize-html` keeps none:
   * it re-serialises from the parse tree and never emits a comment node. That
   * is worth knowing rather than assuming, because `RICH_MARKER` is itself a
   * comment — a host cannot smuggle a marker through the allow-list into the
   * middle of a stored value. `rich-text.test.ts` pins it. (Even if one did
   * survive it would be inert: the marker is only ever read as a prefix of the
   * whole column, never looked for in the middle.)
   */

  transformTags: {
    /**
     * Every heading flattened to one level. See `HEADING`.
     */
    h1: HEADING,
    h2: HEADING,
    h3: HEADING,
    h4: HEADING,
    h5: HEADING,
    h6: HEADING,

    /**
     * Links leave the invitation in a new tab, with the opener relationship
     * severed. `noopener` denies the destination a handle on the invitation's
     * `window`; `nofollow` and `ugc` say plainly that this is a link somebody
     * else wrote. The invitation page's `referrer: "no-referrer"` already
     * keeps the token out of the `Referer` header, and `noreferrer` says the
     * same thing a second time at the element.
     */
    a: (tagName, attribs) => ({
      tagName,
      attribs: {
        ...attribs,
        target: "_blank",
        rel: "noopener noreferrer nofollow ugc",
      },
    }),
  },
};

/**
 * One pass of the allow-list over a fragment of HTML.
 *
 * Idempotent: its own output run through it again is unchanged, which is what
 * makes sanitising on the way in and again on the way out safe to do rather
 * than lossy.
 */
export function sanitizeRichText(html: string): string {
  return sanitizeHtml(html, OPTIONS);
}

/** Whether a stored description is rich HTML rather than plain prose. */
export function isRichDescription(stored: string): boolean {
  return stored.startsWith(RICH_MARKER);
}

/** The format a host's form says the box it submitted is in. */
export type DescriptionFormat = "text" | "html";

/**
 * A submitted description as it should be stored.
 *
 * `format` comes from the form, and a crafted POST can of course claim `html`
 * for anything — which costs nothing, because claiming `html` only means the
 * value is run through the allow-list. The dangerous direction, a value
 * claiming to be plain text and then being rendered as HTML, is not reachable:
 * `text` is stored verbatim and rendered escaped.
 *
 * Returns `null` for a description the host left empty, including one whose
 * markup carried no words — an editor that has been clicked in and emptied
 * leaves `<p><br></p>` behind, and that is not a description.
 */
export function storedDescription(
  body: string | null,
  format: DescriptionFormat,
): string | null {
  if (body === null) return null;

  if (format === "text") {
    const text = body.trim();
    return text === "" ? null : text;
  }

  const clean = sanitizeRichText(stripMarker(body)).trim();
  return hasWords(clean) ? `${RICH_MARKER}${clean}` : null;
}

/**
 * A stored description, ready to render — sanitised again on the way out.
 *
 * `kind: "plain"` is the answer for every row written before this ticket, and
 * its `text` belongs in JSX as a value, where React escapes it. `kind: "rich"`
 * is the only thing that may be handed to `dangerouslySetInnerHTML`, and its
 * `html` has been through the allow-list on this request, not merely at some
 * point in the past.
 */
export type RenderableDescription =
  { kind: "plain"; text: string } | { kind: "rich"; html: string };

export function renderableDescription(
  stored: string | null | undefined,
): RenderableDescription | null {
  if (stored === null || stored === undefined) return null;

  if (!isRichDescription(stored)) {
    return stored.trim() === "" ? null : { kind: "plain", text: stored };
  }

  const html = sanitizeRichText(stripMarker(stored)).trim();
  return hasWords(html) ? { kind: "rich", html } : null;
}

/**
 * The host's own words with the formatting taken off: what the description is
 * for a plain-text reader, and the length the 5000-character limit is about.
 * A host is told their description is too long because of what they wrote, not
 * because of how many `<strong>`s the editor emitted around it.
 */
export function descriptionText(stored: string | null | undefined): string {
  const renderable = renderableDescription(stored);
  if (renderable === null) return "";
  if (renderable.kind === "plain") return renderable.text;
  return sanitizeHtml(renderable.html, {
    allowedTags: [],
    allowedAttributes: {},
  })
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

/**
 * The HTML source a host edits, with the marker taken off so the box they type
 * in never shows it, and the format that box is in.
 *
 * With JavaScript the editor renders this; without it the host gets the markup
 * itself in a textarea, which is honest — it is what is stored — and still
 * submits and still gets sanitised.
 */
export function editableDescription(stored: string | null | undefined): {
  body: string;
  format: DescriptionFormat;
} {
  if (stored === null || stored === undefined)
    return { body: "", format: "text" };
  if (!isRichDescription(stored)) return { body: stored, format: "text" };
  return { body: stripMarker(stored), format: "html" };
}

function stripMarker(value: string): string {
  return value.startsWith(RICH_MARKER)
    ? value.slice(RICH_MARKER.length)
    : value;
}

/**
 * Whether sanitised markup carries anything a guest would read. `<p><br></p>`
 * and `<ul><li></li></ul>` are what an editor leaves behind when it is emptied,
 * and neither is a description.
 */
function hasWords(html: string): boolean {
  return (
    sanitizeHtml(html, { allowedTags: [], allowedAttributes: {} }).trim() !== ""
  );
}

/**
 * A description on its way into the column, re-sanitised.
 *
 * The last line of defence at the storage boundary, for the callers that do
 * not go through a host form at all — the JSON API, a seed script, a future
 * code path nobody has written yet. It takes a value already in stored form
 * and puts it through the same treatment: marked rich content is sanitised
 * again; anything unmarked is plain text and is left exactly as it is, because
 * plain text is escaped on display and mangling a host's angle brackets would
 * be a bug with no safety to show for it.
 */
export function storedDescriptionForColumn(
  value: string | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  return storedDescription(value, isRichDescription(value) ? "html" : "text");
}
