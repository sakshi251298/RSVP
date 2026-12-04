import { useEventTheme } from "@/lib/event-theme";

/**
 * The host's accent colour, read off the event the page is rendering.
 *
 * `useEventTheme` (KAN-19) turns a colour into the `style` object that
 * overrides `--primary`, `--primary-foreground` and the boundary accent for a
 * subtree. All this adds is the field it reads, which is the whole reason the
 * file exists: it is a seam, and it is deliberately one line wide.
 *
 * The seam was a prediction, and the prediction held. When KAN-20 wrote this
 * page there was no `theme_color` column — an earlier version of that ticket
 * said there was and there never had been — so the property was declared
 * optional, which is how a column that does not exist is expressed in a type,
 * and every invitation rendered on the palette's own accent, correctly rather
 * than as a fallback. KAN-23 added the column and the host-facing field, and
 * KAN-37 carried it into `PublicEventView` beside the flyer. The edit here was
 * deleting the `?`; nothing in the page changed.
 *
 * It still returns `{}` for a missing colour and for an unparseable one alike,
 * which is what makes it safe to spread unconditionally: see the sanitising
 * note in `lib/event-theme`, which is the reason a host-typed string may not
 * simply be interpolated into a `style` attribute.
 */
export function eventAccent(event: {
  themeColor: string | null;
}): Record<string, string> {
  return useEventTheme(event.themeColor);
}
