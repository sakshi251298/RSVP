/**
 * Headcount arithmetic — pure, and the only place the dashboard's numbers are
 * produced.
 *
 * Two kinds of number live here and they are never added together:
 *
 *   - **households** — how many families said yes, no, maybe or nothing at all.
 *     This is the unit of invitation.
 *   - **attendees** — how many *people* those answers represent. This is the
 *     number the caterer is given.
 *
 * Conflating them is the original bug this product exists to fix: "12 yes" from
 * twelve households is not twelve chairs. Every field below says which it is in
 * its own name, so a caller cannot read one as the other by accident.
 *
 * Since KAN-44 the unit of *response* is the person, and that is where the
 * second number now comes from. A listed household's confirmed headcount is a
 * count of its members marked YES — not a figure anybody typed — which also
 * means one household is routinely part confirmed and part tentative. An
 * unlisted guest arriving on the event's general link has no members to count,
 * so they state a number and it is theirs; that path is unchanged, and the two
 * shapes are told apart by a tag on the input rather than by a null.
 *
 * The input is the current set of responses, passed in whole. There is no
 * counter to increment and nothing is remembered between calls: a household
 * that changes its answer, or an invitation that is withdrawn, changes these
 * figures simply by changing (or leaving) the list handed in.
 */

export type ResponseStatus = "YES" | "NO" | "MAYBE";

/**
 * One household's answer, in whichever of the two shapes it has.
 *
 * `PER_MEMBER` carries one status per member who has answered. A member who has
 * not is **absent from the list**, never a fourth status: silence is not a soft
 * yes and there is nothing to count for it.
 *
 * `PARTY_SIZE` carries what an unlisted guest said about themselves.
 */
export type CountableResponse =
  | { shape: "PER_MEMBER"; attendance: ResponseStatus[] }
  | {
      shape: "PARTY_SIZE";
      status: ResponseStatus | null;
      /** Includes the person responding: a household of four is 4, not 3 or 5. */
      partySize: number | null;
    };

export interface HouseholdCounts {
  invited: number;
  responded: number;
  pending: number;
  yes: number;
  no: number;
  maybe: number;
}

export interface AttendeeCounts {
  /** People who said YES. */
  confirmed: number;
  /** People who said MAYBE. Never folded into `confirmed`. */
  tentative: number;
}

export interface ResponseRate {
  respondedHouseholds: number;
  invitedHouseholds: number;
  /** Households, not people. Rounded to whole percent; 0 when none invited. */
  percent: number;
}

export interface DashboardSummary {
  households: HouseholdCounts;
  attendees: AttendeeCounts;
  responseRate: ResponseRate;
}

/**
 * The household's state as one word, for the host's list.
 *
 * For a listed household it is **derived**, because the household no longer has
 * a state of its own: anybody coming makes it a yes, otherwise anybody
 * uncertain makes it a maybe, otherwise everybody who answered declined. A
 * household nobody in has answered is `null` — pending, not no.
 *
 * It is never the authority for a headcount. A household of six with one yes
 * and a household of six with six is the same word and a different number of
 * chairs, which is exactly why `peopleIn` exists separately.
 */
export function householdStatus(
  response: CountableResponse,
): ResponseStatus | null {
  if (response.shape === "PARTY_SIZE") return response.status;
  if (response.attendance.includes("YES")) return "YES";
  if (response.attendance.includes("MAYBE")) return "MAYBE";
  if (response.attendance.includes("NO")) return "NO";
  return null;
}

/**
 * How many people one household's answer represents, split by certainty.
 *
 * Both numbers at once, because a listed household has both: Sakshi says yes
 * and her son says maybe, and that is one chair to lay and one to keep in mind.
 * Returning a single number forced a household into one bucket, which was only
 * ever possible while the household had one status.
 *
 * For an unlisted guest a YES or MAYBE always counts at least the person who
 * answered — they exist, whatever the form carried — so a missing party size
 * floors at 1 rather than vanishing. Validation already requires a size of at
 * least 1 for YES; this is the floor for the MAYBE case, where the spec makes
 * party size optional. A NO counts nobody, whatever number came with it.
 */
export function peopleIn(response: CountableResponse): AttendeeCounts {
  if (response.shape === "PER_MEMBER") {
    let confirmed = 0;
    let tentative = 0;
    for (const status of response.attendance) {
      if (status === "YES") confirmed += 1;
      else if (status === "MAYBE") tentative += 1;
    }
    return { confirmed, tentative };
  }

  if (response.status === "NO" || response.status === null) {
    return { confirmed: 0, tentative: 0 };
  }
  const people = response.partySize === null ? 1 : Math.max(response.partySize, 1);
  return response.status === "YES"
    ? { confirmed: people, tentative: 0 }
    : { confirmed: 0, tentative: people };
}

export function summarize(responses: CountableResponse[]): DashboardSummary {
  const households: HouseholdCounts = {
    invited: responses.length,
    responded: 0,
    pending: 0,
    yes: 0,
    no: 0,
    maybe: 0,
  };
  const attendees: AttendeeCounts = { confirmed: 0, tentative: 0 };

  for (const response of responses) {
    const status = householdStatus(response);
    if (status === null) {
      households.pending += 1;
      continue;
    }
    households.responded += 1;
    if (status === "YES") households.yes += 1;
    else if (status === "MAYBE") households.maybe += 1;
    else households.no += 1;

    // Counted from the answer itself, never from the word above it: a
    // household whose state is "YES" may still have declining members in it.
    const people = peopleIn(response);
    attendees.confirmed += people.confirmed;
    attendees.tentative += people.tentative;
  }

  return {
    households,
    attendees,
    responseRate: {
      respondedHouseholds: households.responded,
      invitedHouseholds: households.invited,
      percent:
        households.invited === 0
          ? 0
          : Math.round((households.responded / households.invited) * 100),
    },
  };
}
