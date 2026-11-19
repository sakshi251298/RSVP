import { describe, it, expect } from "vitest";
import { summarize, peopleIn } from "@/domain/headcount";

/**
 * The arithmetic behind the two numbers a host reads out loud. Pure, so the
 * awkward combinations can be stated directly instead of being set up through
 * five HTTP requests.
 */

const yes = (partySize: number | null) => ({ status: "YES" as const, partySize });
const maybe = (partySize: number | null) => ({ status: "MAYBE" as const, partySize });
const no = () => ({ status: "NO" as const, partySize: 0 });
const pending = () => ({ status: null, partySize: null });

describe("headcount arithmetic", () => {
  it("counts the person who answered inside their own party size", () => {
    // A household of four enters 4. Not 5 (the responder counted twice), not
    // 3 (the responder forgotten).
    expect(peopleIn(yes(4))).toBe(4);
    expect(summarize([yes(4)]).attendees.confirmed).toBe(4);
  });

  it("keeps households and people apart", () => {
    const summary = summarize([yes(4), yes(2), maybe(3), no(), pending()]);

    expect(summary.households.yes).toBe(2);
    expect(summary.attendees.confirmed).toBe(6);
    expect(summary.households.maybe).toBe(1);
    expect(summary.attendees.tentative).toBe(3);
    // A no is a household that answered, and nobody at the table.
    expect(summary.households.no).toBe(1);
    expect(summary.households.responded).toBe(4);
    expect(summary.households.pending).toBe(1);
  });

  it("never folds tentative people into the confirmed figure", () => {
    const summary = summarize([maybe(10)]);
    expect(summary.attendees.confirmed).toBe(0);
    expect(summary.attendees.tentative).toBe(10);
  });

  it("counts a maybe with no party size as the one person who answered", () => {
    // Party size is optional for MAYBE. Somebody still said it, so the
    // household is not zero people — it is at least the person who answered.
    expect(peopleIn(maybe(null))).toBe(1);
    expect(summarize([maybe(null)]).attendees.tentative).toBe(1);
  });

  it("counts nobody from a household that declined or has not answered", () => {
    expect(peopleIn(no())).toBe(0);
    expect(peopleIn(pending())).toBe(0);
    const summary = summarize([no(), pending()]);
    expect(summary.attendees).toEqual({ confirmed: 0, tentative: 0 });
  });

  it("reports the response rate in households", () => {
    expect(summarize([yes(4), pending()]).responseRate).toEqual({
      respondedHouseholds: 1,
      invitedHouseholds: 2,
      percent: 50,
    });
    // Rounded to a whole percent: 2 of 3 is 67, not 66.666…
    expect(summarize([yes(1), yes(1), pending()]).responseRate.percent).toBe(67);
  });

  it("says nothing rather than dividing by zero for an event nobody is invited to", () => {
    const summary = summarize([]);
    expect(summary.responseRate.percent).toBe(0);
    expect(summary.households.invited).toBe(0);
    expect(summary.attendees).toEqual({ confirmed: 0, tentative: 0 });
  });
});
