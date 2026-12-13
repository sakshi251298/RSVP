import { and, asc, eq, sql } from "drizzle-orm";
import type { Executor } from "@/db/client";
import { familyMembers, rsvpAttendance, rsvps } from "@/db/schema";
import { householdStatus } from "@/domain/headcount";
import type { RSVP_STATUSES } from "@/db/schema";
import type { ResponseHolder } from "@/services/rsvp-response";

/**
 * Writing attendance: who may set whose, and what it costs to get it wrong.
 *
 * ## The rule
 *
 * The **main member** of a household may set any member's attendance — "I can
 * accept for all four". **Any other member** may set only their own. The
 * **host** sets nobody's: they invite, re-send, revoke and read.
 *
 * The scope is decided from the credential's holder, which `resolveResponseToken`
 * reads off `family_members.is_primary` at lookup. Nothing in a token says what
 * it may do, so moving the flag moves the power and reissues nothing.
 *
 * ## Last write wins, per person
 *
 * Sakshi accepts for four at 10:00; her husband declines at 11:00; he is
 * declined and the headcount is three. There is no arbitration because there is
 * nothing to arbitrate: the two writes are about two different people.
 *
 * Per *household* that rule was ambiguous — two members submitting different
 * party sizes left the host a number neither of them meant. Per person it is
 * simply the later of two statements about one person.
 *
 * ## Why the envelope is written first
 *
 * `rsvps` is upserted before any member's state changes, in the same
 * transaction, and that ordering is load-bearing twice over. The attendance
 * rows reference it, so it has to exist; and the upsert takes a row lock on
 * `UNIQUE(event_id, family_id)`, so two members answering at the same instant
 * queue behind one another rather than interleaving. The household's row is the
 * serialisation point for the household's answer, which is what it was always
 * for.
 *
 * ## Max party size
 *
 * Not enforced here, and that is a decision rather than an omission. The cap is
 * the host's answer to "how many people may one household bring", and for a
 * listed household the host already answered it by deciding who is in the
 * household. Enforcing it again would mean a guest refused with "this event
 * allows at most 4 people per household" and no way to comply, because they
 * cannot remove their own children from their family — and the only person who
 * could fix it is the host, who is not the one being refused. It still governs
 * the general link, where a guest types a number nobody has checked, and that
 * is the only place it ever protected anything.
 */

export type RsvpStatus = (typeof RSVP_STATUSES)[number];

/** One person's own answer, as a writer states it. */
export interface MemberAnswer {
  memberId: string;
  status: RsvpStatus;
}

export interface WrittenAttendance {
  memberId: string;
  name: string;
  status: RsvpStatus;
}

export type AttendanceAuthority =
  | { ok: true; answers: MemberAnswer[] }
  | { ok: false; reason: "CANNOT_ANSWER_FOR_OTHERS" | "MEMBER_NOT_IN_HOUSEHOLD" };

/**
 * Whether this holder may write these answers, and what the answers resolve to.
 *
 * Returned rather than thrown, and checked **before the transaction opens**, so
 * a refused submission leaves nothing behind.
 *
 * The order of the two refusals matters. A non-main member naming somebody else
 * is told they cannot answer for others *whether or not that id exists* — so
 * the refusal is not a way to probe for members of other households. Only the
 * main member, who is already entitled to the household's member list, can
 * learn that an id is not in it.
 */
export async function authorizeAttendance(
  executor: Executor,
  holder: Extract<ResponseHolder, { kind: "MEMBER" }>,
  familyId: string,
  answers: MemberAnswer[],
): Promise<AttendanceAuthority> {
  // Nobody may be answered for twice in one submission: the later entry would
  // silently win, which is the one thing per-person state is meant to make
  // visible. Collapsed to the last one stated, deliberately and in one place.
  const collapsed = new Map(answers.map((a) => [a.memberId, a.status]));
  const deduped: MemberAnswer[] = [...collapsed].map(([memberId, status]) => ({
    memberId,
    status,
  }));

  if (!holder.isPrimary) {
    if (deduped.some((a) => a.memberId !== holder.memberId)) {
      return { ok: false, reason: "CANNOT_ANSWER_FOR_OTHERS" };
    }
    return { ok: true, answers: deduped };
  }

  const members = await executor
    .select({ id: familyMembers.id })
    .from(familyMembers)
    .where(
      and(eq(familyMembers.familyId, familyId), eq(familyMembers.isActive, true)),
    );
  const active = new Set(members.map((m) => m.id));

  if (deduped.some((a) => !active.has(a.memberId))) {
    return { ok: false, reason: "MEMBER_NOT_IN_HOUSEHOLD" };
  }
  return { ok: true, answers: deduped };
}

/**
 * Every active member of a household, oldest first. What "everyone" means when
 * the main member answers for the whole household in one action.
 */
export async function activeMemberIds(
  executor: Executor,
  familyId: string,
): Promise<string[]> {
  const rows = await executor
    .select({ id: familyMembers.id })
    .from(familyMembers)
    .where(
      and(eq(familyMembers.familyId, familyId), eq(familyMembers.isActive, true)),
    )
    .orderBy(asc(familyMembers.createdAt), asc(familyMembers.id));
  return rows.map((r) => r.id);
}

/**
 * Write the answers and bring the household's envelope into line with them.
 *
 * Runs inside the caller's transaction — `submitRsvp` owns the boundary — so
 * the envelope, the per-person rows and the derived household status commit
 * together or not at all. A host must never read a household whose one-word
 * state disagrees with the people inside it.
 */
export async function writeAttendance(
  tx: Executor,
  {
    rsvpId,
    eventId,
    writerId,
    answers,
    now,
  }: {
    rsvpId: string;
    eventId: string;
    /** The member whose credential authorized this write. Recorded, not trusted. */
    writerId: string;
    answers: MemberAnswer[];
    now: Date;
  },
): Promise<WrittenAttendance[]> {
  await tx
    .insert(rsvpAttendance)
    .values(
      answers.map((answer) => ({
        eventId,
        familyMemberId: answer.memberId,
        rsvpId,
        status: answer.status,
        setAt: now,
        setByFamilyMemberId: writerId,
        /*
          The injected clock, not the column default. `created_at` defaulting
          to the *database's* `now()` while `set_at` takes the app's would put
          two clocks on one row, and with any skew between them a first answer
          could read as set before it was created. One clock per row, and it is
          the one the caller passed — see tests/api/rsvp-clock.test.ts.
        */
        createdAt: now,
      })),
    )
    /**
     * One statement, on conflict do update — never select-then-write. Two
     * members of a household submitting at the same moment is the ordinary
     * case, not the corner one, and a read-then-write loses that race exactly
     * when two people are answering about the same person.
     */
    .onConflictDoUpdate({
      target: [rsvpAttendance.eventId, rsvpAttendance.familyMemberId],
      set: {
        rsvpId,
        /*
         * `excluded.status` — the value the conflicting INSERT was carrying,
         * not a literal. The rows in one statement differ from each other, so
         * a single `set` has to take each row's own status; this is what makes
         * "accept for all four" one statement rather than four.
         */
        status: sql`excluded."status"`,
        setAt: now,
        setByFamilyMemberId: writerId,
      },
    });

  return currentAttendance(tx, rsvpId);
}

/** Every per-person answer on file for this household's record, oldest member first. */
export async function currentAttendance(
  executor: Executor,
  rsvpId: string,
): Promise<WrittenAttendance[]> {
  const rows = await executor
    .select({
      memberId: rsvpAttendance.familyMemberId,
      name: familyMembers.name,
      status: rsvpAttendance.status,
    })
    .from(rsvpAttendance)
    .innerJoin(familyMembers, eq(familyMembers.id, rsvpAttendance.familyMemberId))
    .where(eq(rsvpAttendance.rsvpId, rsvpId))
    .orderBy(asc(familyMembers.createdAt), asc(familyMembers.id));

  return rows.map((row) => ({
    memberId: row.memberId,
    name: row.name,
    status: row.status as RsvpStatus,
  }));
}

/**
 * Recompute the household's one word from the people inside it and store it.
 *
 * The column is stored rather than derived on read for one reason: the reminder
 * sweep's `WHERE status IN ('YES','MAYBE')` has to be a SQL predicate. It is
 * written in the same transaction as the attendance it is derived from, so it
 * is a cache that cannot drift rather than a counter that can — every write
 * recomputes it from the whole set, and nothing increments anything.
 */
export async function syncHouseholdStatus(
  tx: Executor,
  rsvpId: string,
  attendance: WrittenAttendance[],
  now: Date,
): Promise<RsvpStatus> {
  const derived =
    householdStatus({
      shape: "PER_MEMBER",
      attendance: attendance.map((a) => a.status),
    }) ?? "NO";

  await tx
    .update(rsvps)
    .set({ status: derived, updatedAt: now })
    .where(eq(rsvps.id, rsvpId));

  return derived;
}
