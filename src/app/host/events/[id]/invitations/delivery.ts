import type { DeliveryReport, MemberDelivery } from "@/services/invitations";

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
 * household split into members with an address and members without, and the
 * rule picking the response-link recipient is `services/invitation-fanout`'s
 * and is deterministic. So the host can see, at any time and not only in the
 * seconds after they pressed the button, who hears about the event and who
 * does not. A one-shot confirmation would have been easier and worse: the gap
 * it reports is exactly the thing the host needs to come back to.
 */

const normalise = (email: string) => email.trim().toLowerCase();

/**
 * The address holding the credential that answers for the household.
 *
 * This mirrors `fanOutInvitation` deliberately and exactly: the owner's own
 * account address, unless the owner also listed themselves among the members,
 * in which case that member's row is the one addressed. Getting this wrong
 * would be worse than omitting it — a host told the wrong address holds the
 * response link will send the real one to somebody who should not have it.
 *
 * Null when the invitation has no live response token, which is what a revoked
 * household looks like: nobody holds a link that answers.
 */
export function responseLinkRecipient(
  members: DeliveryReport,
  ownerEmail: string,
  hasResponseToken: boolean,
): string | null {
  if (!hasResponseToken) return null;

  const owner = normalise(ownerEmail);
  const asMember = members.withEmail.find(
    (member) => member.email !== null && normalise(member.email) === owner,
  );
  return asMember?.email ?? ownerEmail;
}

/**
 * Everybody the invitation reached, and with which of the two links.
 *
 * The distinction is not cosmetic. The response link answers for the whole
 * household and the invitation link only views, so a host reading this list has
 * to be able to tell which of their relatives holds which — that is the
 * difference between one person being unable to answer and everybody being able
 * to overwrite everybody.
 */
export interface Reached {
  member: MemberDelivery;
  holdsResponseLink: boolean;
}

export function reached(
  members: DeliveryReport,
  responseRecipient: string | null,
): Reached[] {
  const target = responseRecipient === null ? null : normalise(responseRecipient);
  return members.withEmail.map((member) => ({
    member,
    holdsResponseLink:
      target !== null &&
      member.email !== null &&
      normalise(member.email) === target,
  }));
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
