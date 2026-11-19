import { eq, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { rsvpAttendees, rsvps } from "@/db/schema";
import { validateRsvp } from "@/domain/rsvp-validation";
import type { RsvpRejection } from "@/domain/rsvp-validation";
import {
  createAdHocHousehold,
  resolvePublicToken,
} from "@/services/public-invitation";
import type { RSVP_STATUSES } from "@/db/schema";

export type RsvpStatus = (typeof RSVP_STATUSES)[number];

export interface SubmitRsvpInput {
  invitationToken: string;
  status: RsvpStatus;
  partySize?: number | null;
  message?: string | null;
  attendeeNames?: string[];
  /**
   * Only meaningful for a general-link arrival, which has no household yet.
   * Ignored for an invited household: that one already has a name, and letting
   * a link holder rewrite it would let one guest rename another's family.
   */
  householdName?: string | null;
}

export type SubmitRsvpResult =
  | {
      ok: true;
      rsvp: typeof rsvps.$inferSelect;
      attendees: string[];
      /**
       * Returned only to a general-link guest, who is the owner of the ad-hoc
       * household by construction and has no other way to reach their answer
       * again. An invited household's response token belongs to its owner and
       * is never handed out here — holding the view link is not holding the
       * credential.
       */
      responseToken: string | null;
    }
  | { ok: false; reason: "INVITATION_NOT_FOUND" }
  | { ok: false; reason: RsvpRejection["code"]; message: string };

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
 * Validation sits *around* the upsert, never inside it: every rule is decided
 * before a single row is written, which is also why a refused answer leaves no
 * ad-hoc household behind. `now` is a parameter — nothing here reads a global
 * clock, so the deadline's boundary and DST cases are testable as arguments.
 */
export async function submitRsvp(
  input: SubmitRsvpInput,
  now: Date = new Date(),
): Promise<SubmitRsvpResult> {
  const db = getDb();

  const resolved = await resolvePublicToken(input.invitationToken);
  if (!resolved) return { ok: false, reason: "INVITATION_NOT_FOUND" };

  const names = (input.attendeeNames ?? []).map((n) => n.trim()).filter(Boolean);

  const validation = validateRsvp(
    {
      status: input.status,
      partySize: input.partySize ?? null,
      attendeeNames: names,
    },
    resolved.event,
    now,
  );
  if (!validation.ok) {
    return {
      ok: false,
      reason: validation.rejection.code,
      message: validation.rejection.message,
    };
  }

  // Only now that the answer is known to be acceptable does anything get
  // created for a guest nobody listed.
  let invitation = resolved.kind === "INVITATION" ? resolved.invitation : null;
  let responseToken: string | null = null;
  if (resolved.kind === "GENERAL_LINK") {
    const household = await createAdHocHousehold(
      resolved.event.id,
      householdNameFor(input.householdName, names),
    );
    invitation = household.invitation;
    responseToken = household.responseToken;
  }
  if (!invitation) return { ok: false, reason: "INVITATION_NOT_FOUND" };

  const { partySize } = validation;
  const message = input.message?.trim() || null;
  const settled = invitation;

  return db.transaction(async (tx) => {
    const [rsvp] = await tx
      .insert(rsvps)
      .values({
        eventId: settled.eventId,
        familyId: settled.familyId,
        invitationId: settled.id,
        status: input.status,
        partySize,
        message,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [rsvps.eventId, rsvps.familyId],
        set: {
          invitationId: settled.id,
          status: input.status,
          partySize,
          message,
          updatedAt: sql`now()`,
        },
      })
      .returning();

    await tx.delete(rsvpAttendees).where(eq(rsvpAttendees.rsvpId, rsvp.id));
    if (names.length > 0) {
      await tx
        .insert(rsvpAttendees)
        .values(
          // `position` is the guest's own order. Every row here shares one
          // `created_at`, so without it the names come back shuffled.
          names.map((name, position) => ({ rsvpId: rsvp.id, name, position })),
        );
    }

    return { ok: true as const, rsvp, attendees: names, responseToken };
  });
}

/**
 * What to call a household that introduced itself through a public link. The
 * guest's own words first; otherwise the first name they listed, so the host's
 * guest list reads as people rather than as a column of "Guest".
 */
function householdNameFor(given: string | null | undefined, names: string[]): string {
  const trimmed = given?.trim();
  if (trimmed) return trimmed;
  if (names.length > 0) return `${names[0]}'s household`;
  return "Guest household";
}
