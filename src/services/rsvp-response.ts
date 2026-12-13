import { and, asc, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  events,
  families,
  familyMembers,
  invitations,
  rsvpAttendees,
  rsvps,
  rsvpTokens,
} from "@/db/schema";
import { hashToken } from "@/lib/tokens";
import {
  answerShapeFor,
  householdAnswer,
  householdMemberAnswers,
  publicEventView,
} from "@/services/public-invitation";
import type {
  EventRow,
  InvitationRow,
  PublicInvitationView,
} from "@/services/public-invitation";

/**
 * The response credential — the other half of the door.
 *
 * `services/public-invitation` resolves the two *view* credentials (a
 * household's invitation link and an event's general link). This module
 * resolves the one credential that *writes*: a row of `rsvp_tokens`, issued
 * since KAN-44 to each **member** of an invited household, and to the
 * submitter of an ad-hoc household, who has no members at all.
 *
 * They are kept in separate modules on purpose. Reading and writing are
 * different powers here, and a single resolver returning "some token" invites
 * exactly the conflation this ticket exists to remove.
 */

/**
 * Who is holding this credential, and therefore what they may write.
 *
 * A tagged union rather than a nullable member id: "a listed household's
 * member" and "an unlisted guest with a number" are two different things to be,
 * and a null would leave every caller to guess which it had. The distinction
 * decides which shape of answer is even expressible, so it is stated.
 */
export type ResponseHolder =
  | {
      kind: "MEMBER";
      memberId: string;
      memberName: string;
      /**
       * Read from `family_members.is_primary` at **lookup time**, not baked
       * into the token. The main member may set any member of their household;
       * everybody else may set only their own. Moving the flag moves the power
       * without reissuing a link.
       */
      isPrimary: boolean;
    }
  | { kind: "UNLISTED" };

export interface ResolvedResponseToken {
  kind: "RESPONSE";
  event: EventRow;
  invitation: InvitationRow;
  familyId: string;
  familyName: string;
  holder: ResponseHolder;
}

/**
 * A response token to the household whose answer it governs, or null.
 *
 * Null covers every failure a guesser could probe: unknown token, a token whose
 * generation has been superseded (the hash no longer matches), one that was
 * revoked, an invitation that was withdrawn, a deleted event, and a member the
 * host has since retired. They are deliberately indistinguishable from one
 * another.
 *
 * A token can only ever resolve to the household it was minted for, so "another
 * household's token is refused" needs no ownership comparison — there is no way
 * to address a household other than through a credential issued to one of its
 * own members.
 */
export async function resolveResponseToken(
  token: string,
): Promise<ResolvedResponseToken | null> {
  if (!token) return null;

  const [row] = await getDb()
    .select({
      invitation: invitations,
      event: events,
      familyName: families.name,
      memberId: rsvpTokens.familyMemberId,
      memberName: familyMembers.name,
      memberActive: familyMembers.isActive,
      memberIsPrimary: familyMembers.isPrimary,
    })
    .from(rsvpTokens)
    .innerJoin(invitations, eq(invitations.id, rsvpTokens.invitationId))
    .innerJoin(events, eq(events.id, invitations.eventId))
    .innerJoin(families, eq(families.id, invitations.familyId))
    /**
     * Left, not inner: the ad-hoc household's credential has no member, and an
     * inner join would make it resolve to nothing — which is the general-link
     * path, so it would take the whole public flow with it.
     */
    .leftJoin(familyMembers, eq(familyMembers.id, rsvpTokens.familyMemberId))
    .where(
      and(
        eq(rsvpTokens.tokenHash, hashToken(token)),
        isNull(rsvpTokens.revokedAt),
        isNull(invitations.revokedAt),
        isNull(events.deletedAt),
      ),
    )
    .limit(1);

  if (!row) return null;

  /**
   * A retired member's link stops opening. Retiring somebody is the host
   * saying they no longer count toward this household, and a credential that
   * still answered for them would contradict it — silently, in the one figure
   * the host trusts most.
   */
  if (row.memberId !== null && row.memberActive !== true) return null;

  return {
    kind: "RESPONSE",
    event: row.event,
    invitation: row.invitation,
    familyId: row.invitation.familyId,
    familyName: row.familyName,
    holder:
      row.memberId === null
        ? { kind: "UNLISTED" }
        : {
            kind: "MEMBER",
            memberId: row.memberId,
            memberName: row.memberName ?? "",
            isPrimary: row.memberIsPrimary === true,
          },
  };
}

export type CurrentResponse = NonNullable<
  PublicInvitationView["currentResponse"]
>;

/** The answer currently on file for a household, with its attendee list. */
export async function currentResponse(
  eventId: string,
  familyId: string,
): Promise<CurrentResponse | null> {
  return householdAnswer(eventId, familyId);
}

/**
 * What a member sees on returning: the same shape the invitation view returns,
 * so the page and the endpoint render one thing rather than two.
 *
 * It carries no more than the invitation view does — the same event, the same
 * household, the same answers — plus **who the reader is**, which it has to
 * carry because the form it feeds asks a different question of the main member
 * than of anybody else. The extra power this credential grants is to *write*,
 * not to see further.
 */
export async function responseTokenView(
  token: string,
): Promise<PublicInvitationView | null> {
  const resolved = await resolveResponseToken(token);
  if (!resolved) return null;

  const [members, response] = await Promise.all([
    householdMemberAnswers(resolved.event.id, resolved.familyId),
    householdAnswer(resolved.event.id, resolved.familyId),
  ]);

  return {
    tokenKind: "RESPONSE",
    event: publicEventView(resolved.event),
    householdName: resolved.familyName,
    answerShape: answerShapeFor(members),
    members,
    householdMembers: members.map((m) => m.name),
    viewer:
      resolved.holder.kind === "MEMBER"
        ? {
            memberId: resolved.holder.memberId,
            name: resolved.holder.memberName,
            isPrimary: resolved.holder.isPrimary,
          }
        : null,
    currentResponse: response,
  };
}

/** The household's members, so a returning owner sees names rather than blanks. */
export async function householdMemberNames(familyId: string): Promise<string[]> {
  const rows = await getDb()
    .select({ name: familyMembers.name })
    .from(familyMembers)
    .where(
      and(eq(familyMembers.familyId, familyId), eq(familyMembers.isActive, true)),
    )
    .orderBy(asc(familyMembers.createdAt), asc(familyMembers.id));
  return rows.map((r) => r.name);
}
