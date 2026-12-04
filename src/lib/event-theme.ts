import {
  contrastRatio,
  relativeLuminance,
  withMinimumContrast,
} from "./color";

/**
 * Per-event accent colour.
 *
 * A host picks a colour for their event; the invitation page is meant to show
 * it. `useEventTheme` turns that colour into a `style` object of CSS custom
 * properties which, applied to any element, overrides the accent tokens for
 * that subtree only — see the three-layer note at the top of
 * `src/app/globals.css` for why that works.
 */

/**
 * A six-digit lower-case hex colour, hash included, or nothing.
 *
 * The input is a string from the database, so it is a string a host typed,
 * and it ends up inside a `style` attribute. React escapes attribute *text*,
 * but a CSS custom property is a hole in that: `--primary: red; background:
 * url(...)` would be two declarations, not one value. So this does not
 * sanitise — it matches a whitelist and returns null for everything else.
 *
 * Only hex is accepted. Named colours and `oklch()` are both perfectly valid
 * CSS and both rejected, because the narrow grammar is the guarantee, and
 * because a colour picker in a browser emits hex.
 */
export function parseThemeColor(input: string | null | undefined): string | null {
  if (typeof input !== "string") return null;

  const trimmed = input.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(trimmed)) return null;

  const hex =
    trimmed.length === 3
      ? trimmed
          .split("")
          .map((c) => c + c)
          .join("")
      : trimmed;

  return `#${hex.toLowerCase()}`;
}

/**
 * The two text colours that can sit on a host-chosen accent.
 *
 * `globals.css` says never to write a colour literal outside it, and these are
 * the documented exception. They are not palette entries: the accent is
 * arbitrary, so the text on it has to be *computed*, and what is being
 * computed is the two endpoints of legibility rather than a design choice.
 * Everything else about the per-event theme comes from the tokens.
 */
export const ON_DARK_ACCENT = "#ffffff";
export const ON_LIGHT_ACCENT = "#111111";
/**
 * The third one, and the reason there are three.
 *
 * `#111111` is a softer near-black than `#000000` and is the right default on
 * a pale accent. But it is not an *endpoint*: its own relative luminance is
 * 0.0055 rather than 0, and that is enough to open a band of mid-tone accents
 * — saturated magentas and purples around `#d010e0` — where neither white nor
 * `#111111` reaches 4.5:1 and the better of the two tops out at **4.35:1**.
 *
 * KAN-22 found that by sweeping the whole cube rather than trying three
 * colours. With true black as the lower endpoint the worst case in sRGB is
 * 4.58:1, so this is what the derivation escalates to for exactly those
 * colours, and nowhere else. The softer near-black stays the default; AA wins
 * where they disagree.
 */
export const ON_LIGHT_ACCENT_MAX = "#000000";

/**
 * The surfaces a host's accent is drawn *against*, as sRGB — the second
 * documented exception, and for the same reason as the first.
 *
 * A boundary on these pages sits on one of two surfaces: `--card` (the chosen
 * answer's border, the field outlines) or `--background` (a focus ring, which
 * carries `ring-offset-background`). One of each pair is the one worth
 * clamping against, and **it is not the same one in both schemes** — which is
 * the sort of thing that is obvious once stated and otherwise silently wrong:
 *
 *   In light mode the clamp darkens, so the hardest surface to be seen against
 *   is the *darkest* light surface — `--background`, not the white card. A
 *   colour dark enough for the background is comfortably dark enough for the
 *   card. Clamping against the card instead passes at 3.36:1 there and fails
 *   at 2.94:1 on the page three pixels away.
 *
 *   In dark mode the clamp lightens, so it is the *lightest* dark surface —
 *   `--card`, which is lifted off `--background` — and a colour light enough
 *   for the card clears the darker page behind it.
 *
 * They are literals rather than a runtime read of the stylesheet because this
 * runs in a server render with no CSSOM. `tests/unit/theme-contrast.test.ts`
 * parses `globals.css`, asserts these two still match it, and checks the
 * clamped result against *both* surfaces in each scheme rather than only the
 * one it was clamped against — so the reasoning above is checked, not trusted.
 */
export const LIGHT_SURFACE = "#f5f4f2"; // --background, light: oklch(0.967 0.003 85)
export const DARK_SURFACE = "#1a1a1d"; //  --card,       dark:  oklch(0.22 0.006 285)

/** WCAG 2.2 AA, SC 1.4.3: body text on its background. */
export const AA_TEXT_CONTRAST = 4.5;
/** WCAG 2.2 AA, SC 1.4.11: borders, focus rings, state indicators. */
export const AA_NON_TEXT_CONTRAST = 3;

/**
 * The accent-token overrides for one event's colour, as a `style` object.
 *
 * Despite the name this is a plain function — no state, no effects, no
 * context — so it is safe in a server component, which is what every page in
 * this app is. It is named `use*` because it reads as one at the call site and
 * because that is the name the ticket asks later tickets to look for.
 *
 * Spread it onto whatever element should scope the accent:
 *
 *     const theme = useEventTheme(event.themeColor);
 *     return (
 *       <main style={theme}>
 *         <Button>RSVP</Button>   // bg-primary is now the host's colour
 *       </main>
 *     );
 *
 * An absent or unparseable colour yields `{}`, which is a no-op to spread, so
 * no caller needs a conditional.
 *
 * ## The guarantee, and why there are two accents (KAN-22)
 *
 * The promise this file makes is that a host cannot make their own invitation
 * unreadable — the worst they can do is an ugly button. Backgrounds, cards,
 * borders and body text keep coming from the palette; only the accent is
 * overridden. KAN-22 audited that promise against deliberately hostile colours
 * and found it half true, so the output is now two colours rather than one:
 *
 *   `--primary` is the host's colour, untouched. It is a **fill**: the button,
 *   the flyer-less header band, the tint behind the chosen answer. Text on it
 *   is `--primary-foreground`, derived rather than chosen. This half was
 *   *nearly* sound and was reported as sound: the argument was that white and
 *   near-black sit at opposite ends of the luminance range, so the better of
 *   the two is always enough. Sweeping the cube says otherwise — `#111111` is
 *   not an endpoint, and a band of saturated magentas around `#d010e0` bottoms
 *   out at 4.35:1, under AA, with no colour on the page announcing it. See
 *   `ON_LIGHT_ACCENT_MAX`. With true black as the escalation the worst case in
 *   sRGB is 4.58:1, and the host's own colour still survives intact.
 *
 *   `--accent-safe` is the host's colour pushed to at least 3:1 against the
 *   surface behind it, and it is what every **boundary** uses: the focus ring,
 *   the border and the dial of the chosen answer — anything whose whole job is
 *   to be seen against the page rather than to carry text. That half did not
 *   hold at all. A pale yellow gave a focus ring at 1.1:1 against a white card
 *   and pure white gave 1.0:1 — invisible, which on the one page a guest ever
 *   sees means a keyboard user with no way to tell where they are. SC 1.4.11
 *   and SC 2.4.7 both fail, and deriving a *foreground* cannot fix it, because
 *   the failing colour is not behind anything.
 *
 * `--accent-safe` is emitted as two values, one per colour scheme, because the
 * surfaces are near-white in one and near-black in the other and a single
 * colour cannot clear 3:1 against both without being forced into a narrow
 * mid-tone band that would mangle every legitimate choice. Which one applies is
 * decided in CSS — see the `--accent-safe` rule in `globals.css` — which is why
 * `--ring` here is a reference rather than a colour. With no event theme
 * applied, that same rule resolves `--accent-safe` to `--primary`, the
 * palette's own accent, which already clears its targets.
 *
 * Which surface each is clamped against is its own small trap; see
 * `LIGHT_SURFACE`.
 */
export function useEventTheme(
  themeColor: string | null | undefined,
): Record<string, string> {
  const color = parseThemeColor(themeColor);
  if (color === null) return {};

  return {
    "--primary": color,
    "--primary-foreground": onAccent(color),
    "--accent-safe-light": withMinimumContrast(
      color,
      LIGHT_SURFACE,
      AA_NON_TEXT_CONTRAST,
    ),
    "--accent-safe-dark": withMinimumContrast(
      color,
      DARK_SURFACE,
      AA_NON_TEXT_CONTRAST,
    ),
    /*
     * Deliberately a reference, not a colour: the ring has to follow the
     * colour scheme, and a `style` attribute cannot hold a media query.
     */
    "--ring": "var(--accent-safe)",
  };
}

/**
 * Whichever of white or near-black reads better on `color`.
 *
 * Exported because the contrast test asserts the property this rests on — that
 * the winner is never below 4.5:1, for any colour in sRGB — and a test of a
 * claim about a function should be able to call the function.
 */
export function onAccent(color: string): string {
  const onDark = contrastRatio(ON_DARK_ACCENT, color);
  const onLight = contrastRatio(ON_LIGHT_ACCENT, color);

  const preferred = onDark >= onLight ? ON_DARK_ACCENT : ON_LIGHT_ACCENT;
  if (Math.max(onDark, onLight) >= AA_TEXT_CONTRAST) return preferred;

  /*
   * The mid-tone band where the soft near-black is not black enough. White is
   * already an endpoint and cannot be improved on, so the only move left is
   * down — and true black against white is 21:1, which means the worse of the
   * two is 4.58:1 and there is nowhere in sRGB left to fail.
   */
  return contrastRatio(ON_LIGHT_ACCENT_MAX, color) >= onDark
    ? ON_LIGHT_ACCENT_MAX
    : ON_DARK_ACCENT;
}

/** Re-exported so a caller reaching for one does not also reach for `lib/color`. */
export { contrastRatio, relativeLuminance };
