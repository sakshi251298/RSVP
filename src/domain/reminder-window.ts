/**
 * When an event's 72-hour reminder falls due, judged in the event's own zone.
 *
 * Pure, and `now` is always an argument — the same discipline as
 * `domain/deadline`, for the same reason: the boundary cases of this feature
 * (exactly at the send instant, both DST directions, an event published inside
 * the window) are then ordinary function calls rather than a mocked clock.
 *
 * **The reading of "72 hours before", and why it matters.** Taken as a bare
 * duration, the event's zone would be irrelevant: `startsAt - 72h` is the same
 * instant in every zone, and there would be no DST question to get wrong. The
 * requirement says *in the event's local time zone*, so it is read the way a
 * guest reads it — **three days earlier, at the same time of day.** A 6pm
 * Saturday event is reminded at 6pm on the Wednesday, in March as in July. On
 * a transition week that is 71 or 73 hours of elapsed time, and that is the
 * correct answer rather than a rounding error: the hour the clocks moved was
 * never owed to anyone.
 *
 * Both readings coincide outside transition weeks, which is exactly why this
 * has to be stated somewhere rather than left to whichever arithmetic was
 * written first.
 *
 * No date library: `Intl` carries the runtime's IANA rules, and
 * `zonedWallClockToInstant` already knows how to turn a wall clock in a zone
 * back into an instant, including the two-pass correction that makes a
 * transition day land on the right side of itself.
 */

import { zonedWallClockToInstant } from "@/domain/deadline";

/** Three days, i.e. the "72 hours" of the requirement, read as local days. */
export const REMINDER_LEAD_DAYS = 3;

export interface ReminderSubject {
  startsAt: Date | null;
  timezone: string;
}

/**
 * The instant as that zone's clock reads it, as "YYYY-MM-DDTHH:MM".
 *
 * The inverse of `zonedWallClockToInstant`, and the first half of the
 * local-days arithmetic: to subtract three *local* days, the local wall clock
 * is what has to be subtracted from.
 */
export function instantToZonedWallClock(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(instant);

  const field = (type: Intl.DateTimeFormatPartTypes): number => {
    const found = parts.find((p) => p.type === type);
    return found ? Number(found.value) : 0;
  };

  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  // `hour12: false` renders midnight as 24 in some ICU versions; fold it back,
  // exactly as `domain/deadline` does.
  return (
    `${pad(field("year"), 4)}-${pad(field("month"))}-${pad(field("day"))}` +
    `T${pad(field("hour") % 24)}:${pad(field("minute"))}`
  );
}

/**
 * The instant the reminder is owed: the event's local start time, three local
 * days earlier, resolved back through the zone.
 *
 * Null for an event with no start time — there is nothing to count back from,
 * and guessing would send mail about an event with no date in it.
 */
export function reminderSendAt(event: ReminderSubject): Date | null {
  if (event.startsAt === null) return null;

  const local = instantToZonedWallClock(event.startsAt, event.timezone);
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(local);
  if (!match) {
    throw new Error(`Could not read a wall clock for ${event.timezone}: "${local}".`);
  }

  // Date.UTC normalises an out-of-range day, so "the 3rd minus 3 days" crosses
  // into the previous month and year without a calendar table. This is plain
  // civil-date arithmetic on the local date; the zone is applied afterwards.
  const shifted = new Date(
    Date.UTC(
      Number(match[1]),
      Number(match[2]) - 1,
      Number(match[3]) - REMINDER_LEAD_DAYS,
      Number(match[4]),
      Number(match[5]),
    ),
  );
  const wallClock =
    `${shifted.toISOString().slice(0, 10)}T${shifted.toISOString().slice(11, 16)}`;

  return zonedWallClockToInstant(wallClock, event.timezone);
}

/**
 * Is a reminder owed for this event as of `now`?
 *
 * The window is `[sendAt, startsAt)`, which answers two of the ticket's cases
 * by construction:
 *
 *   - **An event published less than 72 hours ahead** is already past its send
 *     instant, so it is due immediately and goes out on the next sweep. The
 *     alternative — deciding the window was missed and staying silent — would
 *     mean the events most in need of a reminder are the only ones that never
 *     get one.
 *   - **An event already under way** is not due. A reminder that arrives after
 *     the party has started is noise, and a sweep that had been down for a week
 *     would otherwise mail every guest about events long finished.
 *
 * Due at exactly the send instant: the opposite choice leaves the sweep that
 * fires on the second with nothing to do.
 */
export function reminderDue(event: ReminderSubject, now: Date): boolean {
  const sendAt = reminderSendAt(event);
  if (sendAt === null || event.startsAt === null) return false;
  return now.getTime() >= sendAt.getTime() && now.getTime() < event.startsAt.getTime();
}
