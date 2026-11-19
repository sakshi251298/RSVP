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
import { publicEventView } from "@/services/public-invitation";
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
 * resolves the one credential that *writes*: `rsvp_tokens.token`, issued to a
 * household's owner alone, and to the submitter of an ad-hoc household, who is
 * its owner by construction.
 *
 * They are kept in separate modules on purpose. Reading and writing are
 * different powers here, and a single resolver returning "some token" invites
 * exactly the conflation this ticket exists to remove.
 */

export interface ResolvedResponseToken {
  kind: "RESPONSE";
  event: EventRow;
  invitation: InvitationRow;
  familyId: string;
  familyName: string;
}

/**
 * A response token to the household whose answer it governs, or null.
 *
 * Null covers every failure a guesser could probe: unknown token, a token whose
 * generation has been superseded (the hash no longer matches), one that was
 * revoked, an invitation that was withdrawn, a deleted event. They are
 * deliberately indistinguishable from one another.
 *
 * A token can only ever resolve to the household it was minted for, so "another
 * household's token is refused" needs no ownership comparison — there is no way
 * to address a household other than through its own credential.
 */
export async function resolveResponseToken(
  token: string,
): Promise<ResolvedResponseToken | null> {
  if (!token) return null;

  const [row] = await getDb()
    .select({ invitation: invitations, event: events, familyName: families.name })
    .from(rsvpTokens)
    .innerJoin(invitations, eq(invitations.id, rsvpTokens.invitationId))
    .innerJoin(events, eq(events.id, invitations.eventId))
    .innerJoin(families, eq(families.id, invitations.familyId))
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

  return {
    kind: "RESPONSE",
    event: row.event,
    invitation: row.invitation,
    familyId: row.invitation.familyId,
    familyName: row.familyName,
  };
}

export interface CurrentResponse {
  status: (typeof rsvps.$inferSelect)["status"];
  partySize: number | null;
  message: string | null;
  attendeeNames: string[];
  updatedAt: Date;
}

/** The answer currently on file for a household, with its attendee list. */
export async function currentResponse(
  eventId: string,
  familyId: string,
): Promise<CurrentResponse | null> {
  const db = getDb();

  const [existing] = await db
    .select()
    .from(rsvps)
    .where(and(eq(rsvps.eventId, eventId), eq(rsvps.familyId, familyId)))
    .limit(1);
  if (!existing) return null;

  const rows = await db
    .select({ name: rsvpAttendees.name })
    .from(rsvpAttendees)
    .where(eq(rsvpAttendees.rsvpId, existing.id))
    .orderBy(asc(rsvpAttendees.position), asc(rsvpAttendees.id));

  return {
    status: existing.status,
    partySize: existing.partySize,
    message: existing.message,
    attendeeNames: rows.map((r) => r.name),
    updatedAt: existing.updatedAt,
  };
}

/**
 * What the owner sees on returning: the same shape the invitation view returns,
 * so the page and the endpoint render one thing rather than two.
 *
 * It carries no more than the invitation view does — the same event, the same
 * household, the same answer — because the extra power this credential grants
 * is to *write*, not to see further.
 */
export async function responseTokenView(
  token: string,
): Promise<PublicInvitationView | null> {
  const resolved = await resolveResponseToken(token);
  if (!resolved) return null;

  const [householdMembers, response] = await Promise.all([
    householdMemberNames(resolved.familyId),
    currentResponse(resolved.event.id, resolved.familyId),
  ]);

  return {
    tokenKind: "RESPONSE",
    event: publicEventView(resolved.event),
    householdName: resolved.familyName,
    householdMembers,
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
