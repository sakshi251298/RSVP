import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { familyMembers, rsvpAttendees, rsvps } from "@/db/schema";
import { validateRsvp } from "@/domain/rsvp-validation";
import type { RsvpRejection } from "@/domain/rsvp-validation";
import {
  createAdHocHousehold,
  resolvePublicToken,
} from "@/services/public-invitation";
import { resolveResponseToken } from "@/services/rsvp-response";
import type { RSVP_STATUSES } from "@/db/schema";

export type RsvpStatus = (typeof RSVP_STATUSES)[number];

export interface SubmitRsvpInput {
  /**
   * The credential the writer presented. Two of the three open this path: an
   * event's **general link** (a first answer from a guest nobody listed) and a
   * household's **response token** (the owner answering, or changing an answer
   * already given). A household's **invitation link** is refused — it admits
   * the bearer to read, never to write.
   */
  token: string;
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
  /**
   * The caller presented a household's *view* link. Distinct from "not found"
   * on purpose: the link is real and the bearer may read with it — what they
   * may not do is answer for the household. The owner holds that credential.
   */
  | { ok: false; reason: "VIEW_LINK_CANNOT_SUBMIT"; message: string }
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

  /**
   * Which credential is this? The response token is tried first, because it is
   * the only one that may change an existing answer; a general link falls
   * through to the view resolver, and a household's invitation link resolves
   * there too — and is then refused.
   */
  const resolved =
    (await resolveResponseToken(input.token)) ??
    (await resolvePublicToken(input.token));
  if (!resolved) return { ok: false, reason: "INVITATION_NOT_FOUND" };

  if (resolved.kind === "INVITATION") {
    return {
      ok: false,
      reason: "VIEW_LINK_CANNOT_SUBMIT",
      message:
        "This link shows the invitation but can't answer for your household. " +
        "The person who set up your household was sent the link that can.",
    };
  }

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

  if (resolved.kind !== "GENERAL_LINK" && !resolved.invitation) {
    return { ok: false, reason: "INVITATION_NOT_FOUND" };
  }

  const { partySize } = validation;
  const message = input.message?.trim() || null;

  return db.transaction(async (tx) => {
    // Only now that the answer is known to be acceptable does anything get
    // created for a guest nobody listed — and it is created *inside this
    // transaction*, so the household and the answer that caused it commit
    // together or not at all. Committing the household first left a phantom
    // on the host's dashboard for every failed attempt.
    let responseToken: string | null = null;
    let settled = resolved.kind === "RESPONSE" ? resolved.invitation : null;
    if (resolved.kind === "GENERAL_LINK") {
      const household = await createAdHocHousehold(
        tx,
        resolved.event.id,
        householdNameFor(input.householdName, names),
      );
      settled = household.invitation;
      responseToken = household.responseToken;
    }
    // Unreachable: the only kind without an invitation creates one just above,
    // and INVITATION was refused before the transaction opened.
    if (!settled) throw new Error("submitRsvp: no invitation to write against");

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
          // The injected clock, exactly as the insert above uses it — not SQL
          // `now()`. Two clocks on one row meant that with app/database skew,
          // or any caller passing an explicit `now`, an edit could record
          // `updated_at` earlier than `created_at`. The dashboard shows this
          // column to the host as "when they answered".
          updatedAt: now,
        },
      })
      .returning();

    await tx.delete(rsvpAttendees).where(eq(rsvpAttendees.rsvpId, rsvp.id));
    if (names.length > 0) {
      const claim = await memberClaimer(tx, settled.familyId);
      await tx.insert(rsvpAttendees).values(
        // `position` is the guest's own order. Every row here shares one
        // `created_at`, so without it the names come back shuffled.
        names.map((name, position) => ({
          rsvpId: rsvp.id,
          name,
          position,
          familyMemberId: claim(name),
        })),
      );
    }

    return { ok: true as const, rsvp, attendees: names, responseToken };
  });
}

/**
 * Resolve attendee names to the household's own members, once per submission.
 *
 * Returns a function that takes a name and gives back the id of an active
 * member it belongs to, or null. Each member is handed out **at most once**:
 * two attendee rows reading "Ravi Patel" in a household with a father and a son
 * of that name claim the two of them, not the same row twice. A third would get
 * null — a plus-one who happens to share the name is not a member.
 *
 * Null is the ordinary case, not a failure. An ad-hoc household has no members
 * at all, and any household may name a cousin who is not on its list. The
 * column is nullable precisely so those rows are expressible.
 *
 * Inactive members are not candidates: a retired member is not counted toward
 * a new answer, which is the whole point of retiring them.
 *
 * Matching is on the exact trimmed name, which is what the household typed and
 * what the host reads back. It is a convenience link, not an authority: the
 * guest is never asked to identify members, so a name that does not line up
 * simply leaves the row unlinked.
 */
async function memberClaimer(
  tx: Pick<ReturnType<typeof getDb>, "select">,
  familyId: string,
): Promise<(name: string) => string | null> {
  const members = await tx
    .select({ id: familyMembers.id, name: familyMembers.name })
    .from(familyMembers)
    .where(
      and(eq(familyMembers.familyId, familyId), eq(familyMembers.isActive, true)),
    )
    // Oldest first, so which namesake a single attendee row claims is stable
    // across retries rather than left to the planner.
    .orderBy(asc(familyMembers.createdAt), asc(familyMembers.id));

  const byName = new Map<string, string[]>();
  for (const member of members) {
    const key = member.name.trim();
    const queue = byName.get(key);
    if (queue) queue.push(member.id);
    else byName.set(key, [member.id]);
  }

  return (name) => byName.get(name.trim())?.shift() ?? null;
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
