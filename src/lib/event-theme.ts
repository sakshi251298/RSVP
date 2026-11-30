/**
 * Per-event accent colour.
 *
 * A host picks a colour for their event; the invitation page is meant to show
 * it. `useEventTheme` turns that colour into a `style` object of CSS custom
 * properties which, applied to any element, overrides the accent tokens for
 * that subtree only — see the three-layer note at the top of
 * `src/app/globals.css` for why that works.
 *
 * No page uses this yet. KAN-20 is the first.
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

/** WCAG 2.1 relative luminance of a `#rrggbb` colour. */
function relativeLuminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => {
    const srgb = parseInt(hex.slice(i, i + 2), 16) / 255;
    return srgb <= 0.03928
      ? srgb / 12.92
      : Math.pow((srgb + 0.055) / 1.055, 2.4);
  });

  const [r, g, b] = channels as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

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
 * It overrides `--primary`, `--primary-foreground` and `--ring` and nothing
 * else, deliberately. Backgrounds, cards, borders and body text keep coming
 * from the palette, so a host cannot pick a colour that makes their own
 * invitation unreadable — the worst they can do is an ugly button. The
 * foreground is derived, not supplied: whichever of white or near-black has
 * the better contrast ratio against their colour wins, so text on the accent
 * stays legible whatever they choose.
 *
 * An absent or unparseable colour yields `{}`. That is the normal case today
 * and it is not an error — the page simply keeps the default accent, and
 * spreading an empty object is a no-op, so no caller needs a conditional.
 *
 * NOTE: `events` has no `theme_color` column yet. The requirements call for one
 * (RSVP-High-Level-Requirements.md, event fields) but the schema has never had
 * it, and KAN-14 owns `drizzle/` this wave, so the migration is not here. The
 * signature takes the string the column will hold; the day it lands, callers
 * pass `event.themeColor` and nothing in this file changes.
 */
export function useEventTheme(
  themeColor: string | null | undefined,
): Record<string, string> {
  const color = parseThemeColor(themeColor);
  if (color === null) return {};

  const luminance = relativeLuminance(color);
  const contrastWithWhite = 1.05 / (luminance + 0.05);
  const contrastWithBlack = (luminance + 0.05) / 0.05;

  return {
    "--primary": color,
    "--primary-foreground":
      contrastWithWhite >= contrastWithBlack ? ON_DARK_ACCENT : ON_LIGHT_ACCENT,
    "--ring": color,
  };
}
