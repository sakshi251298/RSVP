import { describe, it, expect } from "vitest";
import { summarize, peopleIn, householdStatus } from "@/domain/headcount";
import type { CountableResponse } from "@/domain/headcount";

/**
 * The arithmetic behind the two numbers a host reads out loud. Pure, so the
 * awkward combinations can be stated directly instead of being set up through
 * five HTTP requests.
 *
 * Since KAN-44 there are two shapes of answer and they count differently. A
 * **listed** household's people are known, so its headcount is a count of
 * members marked YES — nobody types a number. An **unlisted** guest has no
 * members to count, so the number they typed is the headcount, exactly as
 * before. Both appear in the same summary and neither is allowed to be read as
 * the other.
 */

/** A listed household: one status per member, in no particular order. */
const listed = (...attendance: ("YES" | "NO" | "MAYBE")[]): CountableResponse => ({
  shape: "PER_MEMBER",
  attendance,
});

/** An unlisted guest from the event's general link, who typed a number. */
const typed = (
  status: "YES" | "NO" | "MAYBE",
  partySize: number | null,
): CountableResponse => ({ shape: "PARTY_SIZE", status, partySize });

const pending = (): CountableResponse => ({ shape: "PER_MEMBER", attendance: [] });

describe("headcount arithmetic", () => {
  it("counts the members of a listed household who said yes", () => {
    // Nobody typed "4". Four people each said yes, and that is the four.
    expect(peopleIn(listed("YES", "YES", "YES", "YES"))).toEqual({
      confirmed: 4,
      tentative: 0,
    });
    expect(
      summarize([listed("YES", "YES", "YES", "YES")]).attendees.confirmed,
    ).toBe(4);
  });

  it("counts only the members who said yes, not the household", () => {
    // The product owner's own example: Sakshi accepts for four, her husband
    // declines afterwards. Three chairs, and the household is still coming.
    const household = listed("YES", "NO", "YES", "YES");
    expect(peopleIn(household)).toEqual({ confirmed: 3, tentative: 0 });
    expect(householdStatus(household)).toBe("YES");
  });

  it("counts one household's yes and maybe members in both figures at once", () => {
    // Per-household this was inexpressible: one row had one status. Per-person
    // a household is routinely part confirmed and part tentative, and folding
    // the maybes into the caterer's number would be the old bug by a new route.
    expect(peopleIn(listed("YES", "MAYBE", "MAYBE"))).toEqual({
      confirmed: 1,
      tentative: 2,
    });
  });

  it("keeps households and people apart", () => {
    const summary = summarize([
      listed("YES", "YES", "YES", "YES"),
      listed("YES", "YES"),
      listed("MAYBE", "MAYBE", "MAYBE"),
      listed("NO", "NO"),
      pending(),
    ]);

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
    const summary = summarize([listed(...Array(10).fill("MAYBE"))]);
    expect(summary.attendees.confirmed).toBe(0);
    expect(summary.attendees.tentative).toBe(10);
  });

  it("counts a member who has not answered as nobody, not as a maybe", () => {
    // A household of four where only one person has said yes is one chair.
    // Silence is not a soft yes, and the three absent rows say nothing at all.
    expect(peopleIn(listed("YES"))).toEqual({ confirmed: 1, tentative: 0 });
  });

  it("counts nobody from a household that declined or has not answered", () => {
    expect(peopleIn(listed("NO", "NO"))).toEqual({ confirmed: 0, tentative: 0 });
    expect(peopleIn(pending())).toEqual({ confirmed: 0, tentative: 0 });
    const summary = summarize([listed("NO", "NO"), pending()]);
    expect(summary.attendees).toEqual({ confirmed: 0, tentative: 0 });
  });

  describe("the household's one-word state, derived from its members", () => {
    it("is yes when anybody in it is coming", () => {
      expect(householdStatus(listed("NO", "YES", "MAYBE"))).toBe("YES");
    });

    it("is maybe when nobody is certain but somebody might come", () => {
      expect(householdStatus(listed("NO", "MAYBE"))).toBe("MAYBE");
    });

    it("is no only when everybody who answered declined", () => {
      expect(householdStatus(listed("NO", "NO"))).toBe("NO");
    });

    it("is nothing at all until somebody answers", () => {
      expect(householdStatus(pending())).toBeNull();
    });
  });

  describe("an unlisted guest, who has a number instead of members", () => {
    it("counts the party size they typed, including themselves", () => {
      // A household of four enters 4. Not 5 (the responder counted twice), not
      // 3 (the responder forgotten).
      expect(peopleIn(typed("YES", 4))).toEqual({ confirmed: 4, tentative: 0 });
      expect(summarize([typed("YES", 4)]).attendees.confirmed).toBe(4);
    });

    it("counts a maybe with no party size as the one person who answered", () => {
      // Party size is optional for MAYBE. Somebody still said it, so the
      // household is not zero people — it is at least the person who answered.
      expect(peopleIn(typed("MAYBE", null))).toEqual({
        confirmed: 0,
        tentative: 1,
      });
      expect(summarize([typed("MAYBE", null)]).attendees.tentative).toBe(1);
    });

    it("counts nobody for a no, whatever number came with it", () => {
      expect(peopleIn(typed("NO", 0))).toEqual({ confirmed: 0, tentative: 0 });
      expect(peopleIn(typed("NO", 3))).toEqual({ confirmed: 0, tentative: 0 });
    });

    it("keeps its own status rather than deriving one", () => {
      expect(householdStatus(typed("MAYBE", 2))).toBe("MAYBE");
      expect(householdStatus(typed("YES", 2))).toBe("YES");
    });

    it("is counted in the same summary as a listed household", () => {
      const summary = summarize([
        listed("YES", "YES"),
        typed("YES", 3),
      ]);
      expect(summary.households.yes).toBe(2);
      expect(summary.attendees.confirmed).toBe(5);
    });
  });

  it("reports the response rate in households", () => {
    expect(summarize([listed("YES", "YES"), pending()]).responseRate).toEqual({
      respondedHouseholds: 1,
      invitedHouseholds: 2,
      percent: 50,
    });
    // Rounded to a whole percent: 2 of 3 is 67, not 66.666…
    expect(
      summarize([listed("YES"), listed("YES"), pending()]).responseRate.percent,
    ).toBe(67);
  });

  it("says nothing rather than dividing by zero for an event nobody is invited to", () => {
    const summary = summarize([]);
    expect(summary.responseRate.percent).toBe(0);
    expect(summary.households.invited).toBe(0);
    expect(summary.attendees).toEqual({ confirmed: 0, tentative: 0 });
  });
});
