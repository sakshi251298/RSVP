import type { EventStatus } from "@/services/events";
import { formatInTimeZone, timeZoneAbbreviation } from "@/domain/deadline";

/**
 * How an event's state and its dates read on the host's screens.
 *
 * Pure, and separate from the pages, because the list and the edit screen have
 * to agree: a host who reads "Draft" on one and "Unpublished" on the other has
 * been given two states to worry about where there is one.
 */

/** The word for a status, as the host reads it. */
export const STATUS_LABELS: Record<EventStatus, string> = {
  DRAFT: "Draft",
  PUBLISHED: "Published",
  CANCELLED: "Cancelled",
};

/** What the state means for guests, in one line. */
export const STATUS_NOTES: Record<EventStatus, string> = {
  DRAFT: "Nobody can be invited until it is published.",
  PUBLISHED: "Invitations work and households can answer.",
  CANCELLED: "Guests who open their link are told it is off.",
};

/** Which chip a status wears. Tokens only; see `src/app/globals.css`. */
export const STATUS_TONES: Record<EventStatus, "muted" | "success" | "destructive"> = {
  DRAFT: "muted",
  PUBLISHED: "success",
  CANCELLED: "destructive",
};

/**
 * A date as the host means it: in the event's own time zone, named.
 *
 * Never the browser's and never the server's. 00:00 UTC on the 8th is the
 * evening of the 7th in Chicago, and a host whose event is in Chicago means
 * the 7th — so a list that formatted in UTC would show them a date that is not
 * their event's date.
 */
export function eventWhen(
  instant: Date | null,
  timezone: string,
  options: Intl.DateTimeFormatOptions = { dateStyle: "long", timeStyle: "short" },
): string | null {
  if (instant === null) return null;
  return `${formatInTimeZone(instant, timezone, options)} ${timeZoneAbbreviation(
    instant,
    timezone,
  )}`;
}
