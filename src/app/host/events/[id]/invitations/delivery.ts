import type { DeliveryReport, MemberDelivery } from "@/services/invitations";
import type { MemberCredential } from "@/services/member-credentials";

/**
 * How the fan-out's outcome reads on the host's screen.
 *
 * Pure, and separate from the page, because the delivery report is the reason
 * this screen exists and it has to be right: the product's whole claim is that
 * inviting a household reaches *everybody* in it, and the one way to break that
 * claim quietly is to email four of six people and say nothing. So the report
 * is computed, not guessed, and it is shown on every render rather than once in
 * a flash message that a refresh throws away.
 *
 * **Recomputed rather than remembered.** `listInvitations` already returns the
 * household split into members with an address and members without, plus the
 * credential each member holds. So the host can see, at any time and not only
 * in the seconds after they pressed the button, who hears about the event and
 * who does not. A one-shot confirmation would have been easier and worse: the
 * gap it reports is exactly the thing the host needs to come back to.
 */

/**
 * Everybody the invitation reached, and what the link they were sent can
 * answer for.
 *
 * The distinction is not cosmetic, and it is no longer "can answer" versus
 * "cannot": everybody in the household can answer for themselves now, and one
 * person — the main member — can answer for all of them. A host reading this
 * list has to be able to tell which of their relatives is which, because that
 * is who they chase when an answer looks wrong.
 *
 * `scope` is null for somebody with no credential at all, which should not
 * happen and is shown rather than smoothed over.
 */
export type LinkScope = "HOUSEHOLD" | "SELF";

export interface Reached {
  member: MemberDelivery;
  scope: LinkScope | null;
}

export function reached(
  members: DeliveryReport,
  memberLinks: MemberCredential[],
): Reached[] {
  const byMember = new Map(memberLinks.map((link) => [link.memberId, link]));
  return members.withEmail.map((member) => {
    const credential = byMember.get(member.id);
    return {
      member,
      scope: credential ? (credential.isPrimary ? "HOUSEHOLD" : "SELF") : null,
    };
  });
}

/**
 * The one-line summary of a household's delivery, in the host's words.
 *
 * It leads with the gap when there is one. A host skimming twenty households
 * for the ones that need attention should not have to read each in full, and
 * "everyone was emailed" and "two people have no address" are not equally
 * urgent things to say.
 */
export function deliverySummary(members: DeliveryReport): string {
  const reachable = members.withEmail.length;
  const gaps = members.withoutEmail.length;

  if (reachable === 0 && gaps === 0) return "Nobody is in this household yet.";
  if (gaps === 0) {
    return reachable === 1
      ? "1 person was emailed."
      : `All ${reachable} people were emailed.`;
  }
  if (reachable === 0) {
    return gaps === 1
      ? "Nobody was emailed: the one person in this household has no address."
      : `Nobody was emailed: none of the ${gaps} people here have an address.`;
  }
  return `${reachable} emailed, ${gaps} not reached for want of an address.`;
}

/** Plural-aware heading for the people with no address. */
export function gapHeading(count: number): string {
  return count === 1 ? "No email address (1)" : `No email address (${count})`;
}
