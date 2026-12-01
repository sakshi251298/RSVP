import { useEventTheme } from "@/lib/event-theme";

/**
 * The host's accent colour, read off an event row that may not carry one yet.
 *
 * `useEventTheme` (KAN-19) turns a colour into the `style` object that
 * overrides `--primary`, `--primary-foreground` and `--ring` for a subtree.
 * What it needs is the colour, and that is the part that does not exist: an
 * earlier version of KAN-20 said `events.theme_color` was already in the
 * schema and it never has been. KAN-23 adds the column and the host-facing
 * field; KAN-28 owns `drizzle/` this wave, so it is not being added here.
 *
 * So this is the seam, and it is deliberately one line wide. The optional
 * property is how a column that does not exist is expressed in a type: today
 * every row arrives without it and every invitation renders on the palette's
 * own accent, which is the correct look and not a fallback. The day the column
 * lands, rows arrive with it, `useEventTheme` parses it, and nothing in this
 * file or in the page changes — the only edit will be deleting the `?`.
 *
 * It returns `{}` for a missing colour and for an unparseable one alike, which
 * is what makes it safe to spread unconditionally: see the sanitising note in
 * `lib/event-theme`, which is the reason a host-typed string may not simply be
 * interpolated into a `style` attribute.
 */
export function eventAccent(event: {
  themeColor?: string | null;
}): Record<string, string> {
  return useEventTheme(event.themeColor ?? null);
}
