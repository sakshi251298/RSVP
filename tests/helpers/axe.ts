import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import type { AxeResults, Result } from "axe-core";

/**
 * The automated half of the WCAG 2.2 AA audit (KAN-22).
 *
 * Every page in this app is a server component, so it renders to markup with
 * `renderToStaticMarkup` and needs no browser. That markup is parsed into a
 * jsdom document and axe-core is run inside it, against the WCAG 2.0, 2.1 and
 * 2.2 A/AA rule sets.
 *
 * ## What this can and cannot see
 *
 * It sees everything that lives in the markup: labels and their associations,
 * ARIA roles and attributes, the heading outline, landmarks, `alt` text,
 * duplicate ids, form elements without names, nesting that a screen reader
 * would mis-announce. That is the majority of what goes wrong, and all of it
 * regresses silently without a check like this one.
 *
 * It cannot see anything that needs layout or a real stylesheet. There is no
 * Tailwind here — the class names are present but no rule matches them — so
 * axe's `color-contrast` rule has no computed colours to measure and is turned
 * off rather than left to report "incomplete" forever. **Contrast is covered
 * instead by `tests/unit/theme-contrast.test.ts`, which computes the ratios
 * from the token values and the host-chosen accent directly.** It also cannot
 * see focus order, focus visibility, or what a screen reader actually says;
 * those are the manual checks recorded in `docs/a11y/wcag-2.2-aa.md`.
 */

const require = createRequire(import.meta.url);
const AXE_SOURCE = readFileSync(require.resolve("axe-core"), "utf8");

/** The tags that make up "WCAG 2.2 AA", conformance being cumulative. */
export const WCAG_22_AA_TAGS = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
  "wcag22aa",
];

/**
 * Rules that cannot be judged from markup alone, and where they are judged
 * instead. Anything disabled here must name its replacement — an audit that
 * quietly drops a criterion is worse than no audit, because it looks like
 * coverage.
 */
const UNJUDGEABLE_WITHOUT_STYLES = {
  // No stylesheet is loaded, so there are no computed colours to measure.
  // See tests/unit/theme-contrast.test.ts.
  "color-contrast": true,
  "color-contrast-enhanced": true,
} as const;

/**
 * Rules axe files under "best practice" rather than under a WCAG tag, and which
 * this audit runs anyway because KAN-22 asks for them by name.
 *
 * The heading outline is the clearest case. "Headings form a correct outline"
 * is an acceptance criterion on the ticket, and it is how a screen-reader user
 * navigates a page they did not ask to be on — but skipping from `h1` to `h3`
 * breaks no success criterion at AA, so running only the WCAG tags would have
 * left the criterion unchecked while the run came back green.
 */
const STRUCTURAL_RULES = [
  "heading-order",
  "page-has-heading-one",
  "landmark-one-main",
  "landmark-unique",
  "region",
];

export interface AuditOptions {
  /** A `lang` for the document; defaults to the `en` every page is served as. */
  lang?: string;
  /**
   * Rules to skip for this one document, each with a reason.
   *
   * There is exactly one caller using this: a loading skeleton has no `h1`
   * because it has no content yet, and demanding one would mean inventing a
   * heading for a page that is about to be replaced.
   */
  skip?: Record<string, string>;
}

/**
 * Run the audit over one page's markup, returning axe's violations.
 *
 * The markup is a fragment: a page component renders its own `<main>` but Next
 * supplies `<html>` and `<body>`. Those are added here so that the document
 * rules (`html-has-lang`, `region`, `landmark-one-main`) are evaluated against
 * what a browser would actually receive.
 */
export async function auditMarkup(
  html: string,
  options: AuditOptions = {},
): Promise<Result[]> {
  const dom = new JSDOM(
    `<!DOCTYPE html><html lang="${options.lang ?? "en"}"><head><title>Page under audit</title></head><body>${html}</body></html>`,
    { runScripts: "outside-only", pretendToBeVisual: true },
  );

  /*
   * jsdom implements neither `elementFromPoint` nor `elementsFromPoint`, and
   * axe calls them from `isModalOpen` — it samples five viewport points to
   * decide whether a modal is covering the page, which it needs before
   * answering "does this page have an `h1`" (a heading behind an open dialog
   * does not count).
   *
   * Without them the call **threw**, axe caught the error, recorded
   * `error-occurred` on the node, and skipped the rule. Nothing surfaced:
   * the rule reported neither a pass nor a violation, so every page went
   * through `page-has-heading-one` and `landmark-one-main` untested while the
   * audit came back green. KAN-38 found it on a page that genuinely has no
   * `h1` and watched it pass.
   *
   * Returning an empty stack is the right answer for a static document: there
   * is no layout here and no modal, so `isModalOpen` resolves to false and
   * both rules evaluate the markup as written.
   */
  const hitTest = {
    elementFromPoint: () => null,
    elementsFromPoint: () => [] as Element[],
  };
  Object.assign(dom.window.document, hitTest);

  try {
    dom.window.eval(AXE_SOURCE);
    // axe installs its own `elementsFromPoint` shim over the document when the
    // method is absent, and that shim calls `elementFromPoint`. Re-assigning
    // after the eval keeps both pointing at the stub above.
    Object.assign(dom.window.document, hitTest);

    const run = (
      dom.window as unknown as {
        axe: { run: (ctx: unknown, opts: unknown) => Promise<AxeResults> };
      }
    ).axe.run;

    const skipped = new Set(Object.keys(options.skip ?? {}));
    const disabled = Object.fromEntries(
      [...Object.keys(UNJUDGEABLE_WITHOUT_STYLES), ...skipped].map((id) => [
        id,
        { enabled: false },
      ]),
    );

    /*
     * Two passes, because axe's `runOnly` is a filter and not a union: a rule
     * outside the chosen tags stays off however explicitly it is enabled. The
     * WCAG tags are the conformance check; the named structural rules are the
     * ticket's own criteria, which axe happens to file elsewhere.
     */
    // Sequentially: axe keeps state on the window while it runs and is not
    // re-entrant, so two overlapping runs in one document is a flake waiting
    // to happen.
    const conformance = await run(dom.window.document, {
      runOnly: { type: "tag", values: WCAG_22_AA_TAGS },
      rules: disabled,
    });
    const structure = await run(dom.window.document, {
      runOnly: {
        type: "rule",
        values: STRUCTURAL_RULES.filter((id) => !skipped.has(id)),
      },
    });

    return [...conformance.violations, ...structure.violations];
  } finally {
    dom.window.close();
  }
}

/** Violations as something a failing test can be read from. */
export function describeViolations(violations: Result[]): string {
  return violations
    .map((v) => {
      const where = v.nodes
        .map((n) => `      ${n.html.slice(0, 200)}`)
        .join("\n");
      return `  [${v.impact}] ${v.id}: ${v.help}\n    ${v.helpUrl}\n${where}`;
    })
    .join("\n");
}
