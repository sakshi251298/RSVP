/**
 * The RSVP deadline, judged in the event's time zone.
 *
 * Pure: every function here takes `now` (or an instant) as an argument. No
 * global clock is read anywhere in this module, which is what lets the boundary
 * and the DST cases be ordinary function arguments rather than a mocked clock.
 *
 * The deadline is stored as `timestamptz` — an instant. The event's zone is
 * what turns a host's intention ("9am on the 8th") into that instant, and what
 * turns it back into something a guest can read. Both directions live here so
 * only one piece of code knows how a zone is applied.
 *
 * No date library: `Intl.DateTimeFormat` carries the IANA rules the runtime
 * already ships, including every DST transition, and it cannot drift out of
 * date the way a hand-rolled offset table does.
 */

export interface DeadlineSubject {
  rsvpDeadline: Date | null;
  timezone: string;
}

/**
 * The zone's UTC offset in milliseconds at a given instant — positive east of
 * Greenwich. Derived by formatting the instant in the zone and reading the
 * wall clock back, which is the only way to get the offset *in force at that
 * moment* rather than a zone's nominal one.
 */
function offsetMsAt(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(instant);

  const field = (type: Intl.DateTimeFormatPartTypes): number => {
    const found = parts.find((p) => p.type === type);
    return found ? Number(found.value) : 0;
  };

  // `hour12: false` renders midnight as 24 in some ICU versions; fold it back.
  const asIfUtc = Date.UTC(
    field("year"),
    field("month") - 1,
    field("day"),
    field("hour") % 24,
    field("minute"),
    field("second"),
  );
  return asIfUtc - instant.getTime();
}

const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;

/**
 * "2026-03-08T09:00" in "America/Chicago" -> the instant that wall clock names.
 *
 * Two passes, because the offset to subtract depends on the answer: the first
 * pass guesses using the offset at the naive instant, the second corrects using
 * the offset actually in force at the guessed instant. That second pass is what
 * makes a deadline on a transition day land on the right side of it.
 *
 * Times inside a spring-forward gap do not exist; they resolve to a real
 * neighbouring instant rather than throwing. A host cannot type one into a
 * deadline picker in practice, and refusing to answer would be worse than
 * choosing.
 */
export function zonedWallClockToInstant(wallClock: string, timeZone: string): Date {
  const match = WALL_CLOCK.exec(wallClock.trim());
  if (!match) {
    throw new Error(
      `Expected a wall clock of the form YYYY-MM-DDTHH:MM, received "${wallClock}".`,
    );
  }

  const naive = Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4]),
    Number(match[5]),
    match[6] ? Number(match[6]) : 0,
  );

  let instant = naive - offsetMsAt(new Date(naive), timeZone);
  instant = naive - offsetMsAt(new Date(instant), timeZone);
  return new Date(instant);
}

/**
 * Has the moment passed?
 *
 * The comparison is instant against instant, which is correct in every zone
 * precisely *because* the zone was already applied when the deadline was set.
 * At exactly the deadline the current time is not before it, so the deadline
 * has passed: the stated rule is "before the deadline", and the alternative
 * leaves one ambiguous millisecond for the one guest who submits on the second.
 *
 * An event with no deadline never closes.
 */
export function deadlinePassed(event: DeadlineSubject, now: Date): boolean {
  if (event.rsvpDeadline === null) return false;
  return now.getTime() >= event.rsvpDeadline.getTime();
}

/** The instant as the guest should read it: local to the event, zone named. */
export function formatInTimeZone(
  instant: Date,
  timeZone: string,
  options: Intl.DateTimeFormatOptions = {},
): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    dateStyle: "full",
    timeStyle: "short",
    ...options,
  }).format(instant);
}

/** Just the zone's short name ("CDT"), for labelling a time on the page. */
export function timeZoneAbbreviation(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    timeZoneName: "short",
  }).formatToParts(instant);
  return parts.find((p) => p.type === "timeZoneName")?.value ?? timeZone;
}
