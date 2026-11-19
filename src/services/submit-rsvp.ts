import { and, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { invitations, rsvpAttendees, rsvps } from "@/db/schema";
import { hashToken } from "@/lib/tokens";
import type { RSVP_STATUSES } from "@/db/schema";

export type RsvpStatus = (typeof RSVP_STATUSES)[number];

export interface SubmitRsvpInput {
  invitationToken: string;
  status: RsvpStatus;
  partySize?: number | null;
  message?: string | null;
  attendeeNames?: string[];
}

export type SubmitRsvpResult =
  | { ok: true; rsvp: typeof rsvps.$inferSelect; attendees: string[] }
  | { ok: false; reason: "INVITATION_NOT_FOUND" };

/**
 * The write path for a household's answer.
 *
 * Two rules are load-bearing and should survive every later change to this file:
 *
 * 1. ONE statement, `insert ... on conflict (event_id, family_id) do update`.
 *    Never select-then-insert. A read-then-write loses the race when two members
 *    of a household submit at the same moment, which is the duplicate the whole
 *    product exists to prevent. The reviewable rule: no `select ... from rsvps`
 *    anywhere in this path.
 * 2. Attendees are rewritten wholesale inside the same transaction as the upsert,
 *    so a response is never visible with a half-replaced attendee list.
 *
 * Deliberately NOT here yet, and owned by the RSVP submission ticket: party-size
 * limits, status/party-size agreement, attendee-count agreement, the deadline
 * check in the event's time zone, and the published/cancelled check. When those
 * arrive they belong in `domain/` with `now` passed in as an argument, and this
 * function stays the only writer.
 */
export async function submitRsvp(
  input: SubmitRsvpInput,
  now: Date = new Date(),
): Promise<SubmitRsvpResult> {
  const db = getDb();

  const [invitation] = await db
    .select()
    .from(invitations)
    .where(
      and(
        eq(invitations.tokenHash, hashToken(input.invitationToken)),
        isNull(invitations.revokedAt),
      ),
    )
    .limit(1);

  if (!invitation) return { ok: false, reason: "INVITATION_NOT_FOUND" };

  const names = input.attendeeNames ?? [];

  return db.transaction(async (tx) => {
    const [rsvp] = await tx
      .insert(rsvps)
      .values({
        eventId: invitation.eventId,
        familyId: invitation.familyId,
        invitationId: invitation.id,
        status: input.status,
        partySize: input.partySize ?? null,
        message: input.message ?? null,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [rsvps.eventId, rsvps.familyId],
        set: {
          invitationId: invitation.id,
          status: input.status,
          partySize: input.partySize ?? null,
          message: input.message ?? null,
          updatedAt: sql`now()`,
        },
      })
      .returning();

    await tx.delete(rsvpAttendees).where(eq(rsvpAttendees.rsvpId, rsvp.id));
    if (names.length > 0) {
      await tx
        .insert(rsvpAttendees)
        .values(names.map((name) => ({ rsvpId: rsvp.id, name })));
    }

    return { ok: true as const, rsvp, attendees: names };
  });
}
