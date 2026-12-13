import { deadlinePassed } from "@/domain/deadline";
import type { EVENT_STATUSES, RSVP_STATUSES } from "@/db/schema";

/**
 * Every rule a household's answer has to satisfy, in one pure function.
 *
 * Pure and parameterised on `now` so the boundary cases — exactly at the
 * deadline, a deadline on the day the clocks change — are arguments rather than
 * a mocked clock. It takes plain data, not rows, so it does not care where the
 * event came from.
 *
 * The client repeats some of these checks so a guest is not told about a
 * mistake only after a round trip. That is for responsiveness; this is the
 * enforcement point, and a submission that never touched the form has to pass
 * exactly the same way.
 */

export type RsvpStatus = (typeof RSVP_STATUSES)[number];
export type EventStatus = (typeof EVENT_STATUSES)[number];

export interface RsvpSubmission {
  status: RsvpStatus;
  partySize: number | null;
  attendeeNames: string[];
}

export interface RsvpEventRules {
  status: EventStatus;
  maxPartySize: number | null;
  rsvpDeadline: Date | null;
  timezone: string;
}

export type RsvpRejectionCode =
  | "EVENT_NOT_PUBLISHED"
  | "EVENT_CANCELLED"
  | "DEADLINE_PASSED"
  | "PARTY_SIZE_REQUIRED"
  | "PARTY_SIZE_TOO_SMALL"
  | "PARTY_SIZE_NOT_ZERO"
  | "PARTY_SIZE_ABOVE_MAXIMUM"
  | "ATTENDEE_NAMES_INCONSISTENT"
  /** Per-person answers with nobody in them. There is nothing to write. */
  | "ATTENDANCE_REQUIRED";

export interface RsvpRejection {
  code: RsvpRejectionCode;
  /** Written for the guest reading the page, not for the developer. */
  message: string;
}

export type RsvpValidation =
  | { ok: true; partySize: number | null }
  | { ok: false; rejection: RsvpRejection };

const no = (code: RsvpRejectionCode, message: string): RsvpValidation => ({
  ok: false,
  rejection: { code, message },
});

/**
 * Whether the event will take an answer at all — the gate both shapes pass
 * through, and the first thing either of them is checked against.
 *
 * It comes first because a guest who is too late should be told that, not
 * handed a party-size complaint they could correct and still be refused. It is
 * applied **per write**, so a deadline that passes between two members
 * answering stops the second one.
 */
export function eventAcceptsAnswers(
  event: RsvpEventRules,
  now: Date,
): RsvpRejection | null {
  if (event.status === "CANCELLED") {
    return { code: "EVENT_CANCELLED", message: "This event has been cancelled." };
  }
  if (event.status !== "PUBLISHED") {
    return {
      code: "EVENT_NOT_PUBLISHED",
      message: "This event is not open for responses yet.",
    };
  }
  if (deadlinePassed(event, now)) {
    return {
      code: "DEADLINE_PASSED",
      message: "The RSVP deadline for this event has passed.",
    };
  }
  return null;
}

/**
 * Every rule a **listed household's** per-person answer has to satisfy.
 *
 * Shorter than the party-size rules below, and that is the point rather than an
 * omission. The arithmetic those rules police — is the number at least one, does
 * it match the names, is it inside the host's maximum — exists because a guest
 * was typing a number nobody could check. Here each person says yes, no or
 * maybe about themselves, the names are the household's own members, and the
 * headcount is counted rather than declared. There is nothing left to
 * disagree with.
 *
 * **`maxPartySize` is deliberately not applied here.** See the note on
 * `services/attendance`: the host built the household, so the household's size
 * is already the host's own decision, and a guest handed "this event allows at
 * most 4 people per household" has no way to comply — they cannot remove their
 * children from their family. The cap still governs the general link, which is
 * the only place a guest can inflate a headcount.
 *
 * Who may answer for whom is not here either: it depends on the credential,
 * not on the submission, and this module takes plain data and no row.
 */
export function validateMemberAttendance(
  submission: { attendance: unknown[] },
  event: RsvpEventRules,
  now: Date,
): { ok: true } | { ok: false; rejection: RsvpRejection } {
  const gate = eventAcceptsAnswers(event, now);
  if (gate) return { ok: false, rejection: gate };

  if (submission.attendance.length === 0) {
    return {
      ok: false,
      rejection: {
        code: "ATTENDANCE_REQUIRED",
        message: "Say who is coming — at least one person.",
      },
    };
  }

  return { ok: true };
}

export function validateRsvp(
  submission: RsvpSubmission,
  event: RsvpEventRules,
  now: Date,
): RsvpValidation {
  const gate = eventAcceptsAnswers(event, now);
  if (gate) return { ok: false, rejection: gate };

  /**
   * Party size counts the person responding: a household of four enters 4.
   * The one place that rule can be enforced is here, which is why the form
   * says "including yourself" in words rather than leaving it to inference.
   */
  let partySize = submission.partySize;

  if (submission.status === "YES") {
    if (partySize === null) {
      return no(
        "PARTY_SIZE_REQUIRED",
        "Tell us how many people are coming, including yourself.",
      );
    }
    if (partySize < 1) {
      return no(
        "PARTY_SIZE_TOO_SMALL",
        "A yes is at least one person — you. Enter the number coming, including yourself.",
      );
    }
  } else if (submission.status === "NO") {
    // A no is a party of zero whether the form sent one or not, so the host's
    // headcount never has to interpret a null.
    if (partySize !== null && partySize !== 0) {
      return no(
        "PARTY_SIZE_NOT_ZERO",
        "A no means nobody from your household is coming.",
      );
    }
    partySize = 0;
  } else if (partySize !== null && partySize < 1) {
    return no(
      "PARTY_SIZE_TOO_SMALL",
      "Leave the number blank if you are not sure yet, or enter at least one.",
    );
  }

  if (
    event.maxPartySize !== null &&
    partySize !== null &&
    partySize > event.maxPartySize
  ) {
    return no(
      "PARTY_SIZE_ABOVE_MAXIMUM",
      `This event allows at most ${event.maxPartySize} people per household.`,
    );
  }

  /**
   * Names are optional — a guest may answer for a household without listing
   * everyone — but a list that disagrees with the number is a catering error
   * waiting to happen, so a partial list is refused rather than guessed at.
   */
  const names = submission.attendeeNames;
  if (names.length > 0 && names.length !== partySize) {
    return no(
      "ATTENDEE_NAMES_INCONSISTENT",
      partySize === null
        ? "Add the number of people coming, including yourself, alongside their names."
        : `You listed ${names.length} ${names.length === 1 ? "name" : "names"} for a party of ${partySize}.`,
    );
  }

  return { ok: true, partySize };
}
