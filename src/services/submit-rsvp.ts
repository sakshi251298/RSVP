import { and, asc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { familyMembers, rsvpAttendees, rsvps } from "@/db/schema";
import {
  eventAcceptsAnswers,
  validateMemberAttendance,
  validateRsvp,
} from "@/domain/rsvp-validation";
import type { RsvpRejection } from "@/domain/rsvp-validation";
import {
  createAdHocHousehold,
  resolvePublicToken,
} from "@/services/public-invitation";
import { resolveResponseToken } from "@/services/rsvp-response";
import {
  authorizeAttendance,
  currentAttendance,
  syncHouseholdStatus,
  writeAttendance,
  type MemberAnswer,
  type WrittenAttendance,
} from "@/services/attendance";
import type { RSVP_STATUSES } from "@/db/schema";

export type RsvpStatus = (typeof RSVP_STATUSES)[number];

export interface SubmitRsvpInput {
  /**
   * The credential the writer presented. Two kinds open this path: an event's
   * **general link** (a first answer from a guest nobody listed) and a
   * **response credential** — a member's own since KAN-44, or an ad-hoc
   * household's. A household's **invitation link** is refused: it admits the
   * bearer to read, never to write.
   */
  token: string;
  /**
   * Per-person answers. Only a member's credential may carry these, and only
   * the household's main member may name anybody but themselves.
   *
   * Absent, a member's `status` is taken to be about **themselves** — the least
   * power the credential carries, and the right default for a form with one
   * radio group on it. Answering for the household is the explicit act.
   */
  attendance?: MemberAnswer[];
  status?: RsvpStatus;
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
      /** Free-text attendee names. An unlisted guest's list; empty for a listed household. */
      attendees: string[];
      /** Every per-person answer now on file for the household. Empty for an unlisted guest. */
      attendance: WrittenAttendance[];
      /**
       * Returned only to a general-link guest, who has just been given an
       * ad-hoc household and has no other way to reach their answer again. An
       * invited household's members each hold their own credential already,
       * and none of them is ever handed out here.
       */
      responseToken: string | null;
    }
  | { ok: false; reason: "INVITATION_NOT_FOUND" }
  /**
   * The caller presented a household's *view* link. Distinct from "not found"
   * on purpose: the link is real and the bearer may read with it — what they
   * may not do is answer. Their own response link can.
   */
  | { ok: false; reason: "VIEW_LINK_CANNOT_SUBMIT"; message: string }
  /** A member naming somebody else, who is not their household's main member. */
  | { ok: false; reason: "CANNOT_ANSWER_FOR_OTHERS"; message: string }
  | {
      ok: false;
      reason:
        | RsvpRejection["code"]
        | "STATUS_REQUIRED"
        | "MEMBER_NOT_IN_HOUSEHOLD"
        | "PARTY_SIZE_NOT_APPLICABLE"
        | "ATTENDEE_NAMES_NOT_APPLICABLE"
        | "ATTENDANCE_NOT_APPLICABLE";
      message: string;
    };

const refuse = <R extends string>(reason: R, message: string) =>
  ({ ok: false as const, reason, message });

/**
 * The write path for an answer, in either of its two shapes.
 *
 * Three rules are load-bearing and should survive every later change here:
 *
 * 1. ONE statement per table, `insert ... on conflict ... do update`. Never
 *    select-then-insert. A read-then-write loses the race when two members of a
 *    household submit at the same moment, which is the duplicate the whole
 *    product exists to prevent. The reviewable rule: no `select ... from rsvps`
 *    anywhere in this path.
 * 2. The household's envelope is upserted **first**, inside the transaction. It
 *    is what the attendance rows hang off, and the row lock it takes is what
 *    makes two simultaneous submissions queue instead of interleaving.
 * 3. An unlisted guest's attendee names are rewritten wholesale inside that
 *    same transaction, so a response is never visible with a half-replaced
 *    list.
 *
 * Validation sits *around* the writes, never inside them: every rule is decided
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
   * Which credential is this? A response token is tried first, because it is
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
        "This link shows the invitation but can't answer. " +
        "Everyone in your household was sent a link of their own that can.",
    };
  }

  // A member's credential answers per person; an unlisted guest's answers with
  // a number. The two shapes share this function and nothing else.
  if (resolved.kind === "RESPONSE" && resolved.holder.kind === "MEMBER") {
    return submitAttendance(input, resolved, resolved.holder, now);
  }

  if (input.attendance !== undefined) {
    return refuse(
      "ATTENDANCE_NOT_APPLICABLE",
      "This link belongs to a guest rather than to a household with named " +
        "members, so it answers with a number of people rather than person by person.",
    );
  }
  return submitPartySize(input, resolved, now);
}

type ResolvedResponse = Awaited<ReturnType<typeof resolveResponseToken>>;
type ResolvedMember = NonNullable<ResolvedResponse> & { kind: "RESPONSE" };
type MemberHolder = Extract<ResolvedMember["holder"], { kind: "MEMBER" }>;

/**
 * A listed household's answer: one state per person.
 *
 * The party size and the free-text names are **refused** rather than ignored.
 * This household's people are known, so a number attached to its answer either
 * agrees with the members — in which case it says nothing — or disagrees with
 * them, in which case silently dropping it would mean a guest who typed 4
 * seeing a headcount of 1 and no explanation. There is also no answer to
 * "which four": a household of six and a party size of four names nobody.
 */
async function submitAttendance(
  input: SubmitRsvpInput,
  resolved: ResolvedMember,
  holder: MemberHolder,
  now: Date,
): Promise<SubmitRsvpResult> {
  const db = getDb();

  /**
   * Whether the event takes answers at all, before anything about the shape of
   * this one. A guest whose event was cancelled an hour ago should be told
   * that, not corrected on which fields their form sent: the cancellation is
   * the fact they need, and it is true whatever the body looked like.
   */
  const gate = eventAcceptsAnswers(resolved.event, now);
  if (gate) return refuse(gate.code, gate.message);

  if (input.partySize !== undefined && input.partySize !== null) {
    return refuse(
      "PARTY_SIZE_NOT_APPLICABLE",
      "Your household's people are named, so say who is coming rather than how many.",
    );
  }
  if (input.attendeeNames !== undefined && input.attendeeNames.length > 0) {
    return refuse(
      "ATTENDEE_NAMES_NOT_APPLICABLE",
      "Your household's people are already named. Answer for each of them instead of typing names.",
    );
  }

  /**
   * No explicit list means the holder is answering about themselves. It is the
   * least the credential allows, so it is what a bare status means for
   * everybody — the main member included, who has to say so to answer for the
   * rest.
   */
  const stated: MemberAnswer[] | undefined =
    input.attendance ??
    (input.status
      ? [{ memberId: holder.memberId, status: input.status }]
      : undefined);

  if (!stated) {
    return refuse(
      "STATUS_REQUIRED",
      "Say whether you're coming.",
    );
  }

  const validation = validateMemberAttendance(
    { attendance: stated },
    resolved.event,
    now,
  );
  if (!validation.ok) {
    return refuse(validation.rejection.code, validation.rejection.message);
  }

  const authorized = await authorizeAttendance(
    db,
    holder,
    resolved.familyId,
    stated,
  );
  if (!authorized.ok) {
    return authorized.reason === "CANNOT_ANSWER_FOR_OTHERS"
      ? refuse(
          "CANNOT_ANSWER_FOR_OTHERS",
          "You can answer for yourself. Only the first person in your household " +
            "can answer for everybody — everyone else has a link of their own.",
        )
      : refuse(
          "MEMBER_NOT_IN_HOUSEHOLD",
          "That person is not in your household.",
        );
  }

  const invitation = resolved.invitation;
  const message = input.message?.trim() || null;

  return db.transaction(async (tx) => {
    /**
     * The envelope first. It carries the household's message and the
     * invitation it arrived on; its people are in `rsvp_attendance`. The
     * status written here is provisional — it is recomputed from the whole set
     * below, once this submission's rows are in — because a submission about
     * one member says nothing about the household on its own.
     */
    const [rsvp] = await tx
      .insert(rsvps)
      .values({
        eventId: invitation.eventId,
        familyId: invitation.familyId,
        invitationId: invitation.id,
        status: "NO",
        answerShape: "PER_MEMBER",
        // Never authoritative for a listed household, and nulled on the way in
        // so a migrated row's old number cannot be read as current.
        partySize: null,
        message,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [rsvps.eventId, rsvps.familyId],
        set: {
          invitationId: invitation.id,
          answerShape: "PER_MEMBER",
          partySize: null,
          // Only when the writer sent one. The message belongs to the
          // household, so one member answering for themselves must not wipe
          // what another wrote to the host.
          ...(input.message === undefined ? {} : { message }),
          updatedAt: now,
        },
      })
      .returning();

    const attendance = await writeAttendance(tx, {
      rsvpId: rsvp.id,
      eventId: invitation.eventId,
      writerId: holder.memberId,
      answers: authorized.answers,
      now,
    });

    const status = await syncHouseholdStatus(tx, rsvp.id, attendance, now);

    return {
      ok: true as const,
      rsvp: { ...rsvp, status, answerShape: "PER_MEMBER" as const },
      attendees: [],
      attendance,
      responseToken: null,
    };
  });
}

/**
 * An unlisted guest's answer: a status and a number of people.
 *
 * Unchanged from before KAN-44, deliberately. A guest arriving on the event's
 * general link has no members to attend — nobody listed them — so there is
 * nothing to count and they say how many they bring. Two shapes is the honest
 * outcome.
 */
async function submitPartySize(
  input: SubmitRsvpInput,
  resolved: NonNullable<
    Awaited<ReturnType<typeof resolvePublicToken>> | ResolvedResponse
  >,
  now: Date,
): Promise<SubmitRsvpResult> {
  const db = getDb();

  if (!input.status) {
    return refuse("STATUS_REQUIRED", "Say whether you're coming.");
  }
  const status = input.status;

  const names = (input.attendeeNames ?? []).map((n) => n.trim()).filter(Boolean);

  const validation = validateRsvp(
    { status, partySize: input.partySize ?? null, attendeeNames: names },
    resolved.event,
    now,
  );
  if (!validation.ok) {
    return refuse(validation.rejection.code, validation.rejection.message);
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
        status,
        answerShape: "PARTY_SIZE",
        partySize,
        message,
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [rsvps.eventId, rsvps.familyId],
        set: {
          invitationId: settled.id,
          status,
          answerShape: "PARTY_SIZE",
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

    return {
      ok: true as const,
      rsvp,
      attendees: names,
      attendance: await currentAttendance(tx, rsvp.id),
      responseToken,
    };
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
