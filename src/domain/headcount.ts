/**
 * Headcount arithmetic — pure, and the only place the dashboard's numbers are
 * produced.
 *
 * Two kinds of number live here and they are never added together:
 *
 *   - **households** — how many families said yes, no, maybe or nothing at all.
 *     This is the unit of invitation and the unit of response.
 *   - **attendees** — how many *people* those answers represent. This is the
 *     number the caterer is given.
 *
 * Conflating them is the original bug this product exists to fix: "12 yes" from
 * twelve households is not twelve chairs. Every field below says which it is in
 * its own name, so a caller cannot read one as the other by accident.
 *
 * The input is the current set of responses, passed in whole. There is no
 * counter to increment and nothing is remembered between calls: a household that
 * changes its answer, or an invitation that is withdrawn, changes these figures
 * simply by changing (or leaving) the list handed in.
 */

export type ResponseStatus = "YES" | "NO" | "MAYBE";

export interface CountableResponse {
  status: ResponseStatus | null;
  /** Includes the person responding: a household of four is 4, not 3 or 5. */
  partySize: number | null;
}

export interface HouseholdCounts {
  invited: number;
  responded: number;
  pending: number;
  yes: number;
  no: number;
  maybe: number;
}

export interface AttendeeCounts {
  /** People from households that said YES. */
  confirmed: number;
  /** People from households that said MAYBE. Never folded into `confirmed`. */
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
 * How many people one household's answer represents.
 *
 * A YES or MAYBE always counts at least the person who answered — they exist,
 * whatever the form carried — so a missing party size floors at 1 rather than
 * vanishing. Validation already requires a size of at least 1 for YES; this is
 * the floor for the MAYBE case, where the spec makes party size optional.
 * A NO counts nobody, whatever number came with it.
 */
export function peopleIn(response: CountableResponse): number {
  if (response.status === "NO" || response.status === null) return 0;
  if (response.partySize === null) return 1;
  return Math.max(response.partySize, 1);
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
    if (response.status === null) {
      households.pending += 1;
      continue;
    }
    households.responded += 1;
    if (response.status === "YES") {
      households.yes += 1;
      attendees.confirmed += peopleIn(response);
    } else if (response.status === "MAYBE") {
      households.maybe += 1;
      attendees.tentative += peopleIn(response);
    } else {
      households.no += 1;
    }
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
