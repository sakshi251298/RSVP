import { describe, it, expect } from "vitest";
import { validateRsvp } from "@/domain/rsvp-validation";
import type { RsvpEventRules } from "@/domain/rsvp-validation";
import { zonedWallClockToInstant } from "@/domain/deadline";

/**
 * Every rule the server enforces on a submission, as a pure function. The
 * client repeats some of these for responsiveness; this is the enforcement
 * point, and these are the tests that say so.
 */

const now = new Date("2026-06-01T12:00:00Z");

const openEvent: RsvpEventRules = {
  status: "PUBLISHED",
  maxPartySize: 6,
  timezone: "America/Chicago",
  rsvpDeadline: new Date("2026-07-01T00:00:00Z"),
};

const reject = (input: Parameters<typeof validateRsvp>[0], event = openEvent) => {
  const result = validateRsvp(input, event, now);
  if (result.ok) throw new Error("expected the submission to be rejected");
  return result.rejection.code;
};

const accept = (input: Parameters<typeof validateRsvp>[0], event = openEvent) => {
  const result = validateRsvp(input, event, now);
  if (!result.ok) {
    throw new Error(`expected acceptance, got ${result.rejection.code}`);
  }
  return result.partySize;
};

describe("party size counts the person responding", () => {
  it("accepts a household of four answering YES as 4", () => {
    expect(accept({ status: "YES", partySize: 4, attendeeNames: [] })).toBe(4);
  });

  it("accepts a lone guest answering YES as 1", () => {
    expect(accept({ status: "YES", partySize: 1, attendeeNames: [] })).toBe(1);
  });

  // The respondent alone is a party of one, so zero is never a YES.
  it("refuses YES with a party size of zero", () => {
    expect(reject({ status: "YES", partySize: 0, attendeeNames: [] })).toBe(
      "PARTY_SIZE_TOO_SMALL",
    );
  });

  it("refuses YES with no party size at all", () => {
    expect(reject({ status: "YES", partySize: null, attendeeNames: [] })).toBe(
      "PARTY_SIZE_REQUIRED",
    );
  });

  it("records NO as a party of zero, whether or not one was sent", () => {
    expect(accept({ status: "NO", partySize: null, attendeeNames: [] })).toBe(0);
    expect(accept({ status: "NO", partySize: 0, attendeeNames: [] })).toBe(0);
  });

  it("refuses NO with people attending", () => {
    expect(reject({ status: "NO", partySize: 2, attendeeNames: [] })).toBe(
      "PARTY_SIZE_NOT_ZERO",
    );
  });

  it("leaves party size optional for MAYBE", () => {
    expect(accept({ status: "MAYBE", partySize: null, attendeeNames: [] })).toBe(null);
    expect(accept({ status: "MAYBE", partySize: 3, attendeeNames: [] })).toBe(3);
  });
});

describe("party size against the event maximum", () => {
  it("accepts a party exactly at the maximum", () => {
    expect(accept({ status: "YES", partySize: 6, attendeeNames: [] })).toBe(6);
  });

  it("refuses a party above the maximum", () => {
    expect(reject({ status: "YES", partySize: 7, attendeeNames: [] })).toBe(
      "PARTY_SIZE_ABOVE_MAXIMUM",
    );
  });

  it("imposes no limit when the event sets none", () => {
    expect(
      accept({ status: "YES", partySize: 40, attendeeNames: [] }, { ...openEvent, maxPartySize: null }),
    ).toBe(40);
  });
});

describe("attendee names agree with party size", () => {
  it("accepts a full list of names matching the party size", () => {
    expect(
      accept({ status: "YES", partySize: 3, attendeeNames: ["Ada", "Grace", "Alan"] }),
    ).toBe(3);
  });

  it("accepts no names at all", () => {
    expect(accept({ status: "YES", partySize: 3, attendeeNames: [] })).toBe(3);
  });

  it("refuses more names than the party size", () => {
    expect(
      reject({ status: "YES", partySize: 2, attendeeNames: ["Ada", "Grace", "Alan"] }),
    ).toBe("ATTENDEE_NAMES_INCONSISTENT");
  });

  it("refuses fewer names than the party size", () => {
    expect(
      reject({ status: "YES", partySize: 3, attendeeNames: ["Ada", "Grace"] }),
    ).toBe("ATTENDEE_NAMES_INCONSISTENT");
  });

  it("refuses names on a NO", () => {
    expect(reject({ status: "NO", partySize: 0, attendeeNames: ["Ada"] })).toBe(
      "ATTENDEE_NAMES_INCONSISTENT",
    );
  });

  it("refuses names when no party size was given", () => {
    expect(reject({ status: "MAYBE", partySize: null, attendeeNames: ["Ada"] })).toBe(
      "ATTENDEE_NAMES_INCONSISTENT",
    );
  });
});

describe("the event has to be open", () => {
  it("refuses a draft event", () => {
    expect(
      reject({ status: "YES", partySize: 2, attendeeNames: [] }, { ...openEvent, status: "DRAFT" }),
    ).toBe("EVENT_NOT_PUBLISHED");
  });

  it("refuses a cancelled event", () => {
    expect(
      reject({ status: "YES", partySize: 2, attendeeNames: [] }, { ...openEvent, status: "CANCELLED" }),
    ).toBe("EVENT_CANCELLED");
  });
});

describe("the deadline, in the event's zone", () => {
  it("refuses a submission after the deadline", () => {
    const event = {
      ...openEvent,
      rsvpDeadline: zonedWallClockToInstant("2026-06-01T06:00", "America/Chicago"),
    };
    // now is 12:00Z = 07:00 in Chicago: an hour past a 06:00 local deadline.
    expect(reject({ status: "YES", partySize: 2, attendeeNames: [] }, event)).toBe(
      "DEADLINE_PASSED",
    );
  });

  it("accepts a submission before it", () => {
    const event = {
      ...openEvent,
      rsvpDeadline: zonedWallClockToInstant("2026-06-01T08:00", "America/Chicago"),
    };
    // 12:00Z = 07:00 in Chicago, an hour short of the deadline.
    expect(accept({ status: "YES", partySize: 2, attendeeNames: [] }, event)).toBe(2);
  });

  // The event's zone decides, not the server's: the same instant and the same
  // local deadline text land on opposite sides when the zones differ.
  it("closes an Eastern event that a Central event with the same local deadline leaves open", () => {
    const central = {
      ...openEvent,
      timezone: "America/Chicago",
      rsvpDeadline: zonedWallClockToInstant("2026-06-01T07:30", "America/Chicago"),
    };
    const eastern = {
      ...openEvent,
      timezone: "America/New_York",
      rsvpDeadline: zonedWallClockToInstant("2026-06-01T07:30", "America/New_York"),
    };

    expect(accept({ status: "YES", partySize: 1, attendeeNames: [] }, central)).toBe(1);
    expect(reject({ status: "YES", partySize: 1, attendeeNames: [] }, eastern)).toBe(
      "DEADLINE_PASSED",
    );
  });

  it("refuses at the exact deadline instant", () => {
    const rsvpDeadline = new Date(now);
    expect(
      reject({ status: "YES", partySize: 1, attendeeNames: [] }, { ...openEvent, rsvpDeadline }),
    ).toBe("DEADLINE_PASSED");
  });
});

describe("rule precedence", () => {
  // A guest who is too late should be told they are too late, not handed a
  // party-size complaint they could "fix" and still be refused.
  it("reports the closed event before anything about the answer itself", () => {
    expect(
      reject(
        { status: "YES", partySize: 99, attendeeNames: ["one", "two"] },
        { ...openEvent, status: "CANCELLED" },
      ),
    ).toBe("EVENT_CANCELLED");
  });
});
