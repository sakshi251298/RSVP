import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  families,
  familyMembers,
  invitations,
  events,
  rsvpAttendance,
  rsvpAttendees,
  rsvps,
} from "@/db/schema";
import { requirePermission } from "@/services/authorization";

/**
 * Household management. Every function here takes the calling user's id and
 * scopes its own query by `owner_id`; there is no unscoped read or write of a
 * family in this module. That is deliberate: if ownership were checked in the
 * route handler instead, a future route that forgot the check would silently
 * expose another user's relatives' contact details.
 *
 * A missing family and someone else's family are both reported as
 * `NOT_FOUND` by the caller — the existence of another user's household is
 * itself private.
 */

export type FamilyRow = typeof families.$inferSelect;
export type MemberRow = typeof familyMembers.$inferSelect;

export interface MemberView {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  relationship: string | null;
  isActive: boolean;
  /**
   * The household's main member: the one whose response credential may set
   * every member's attendance. Exactly one per household, enforced by a partial
   * unique index.
   */
  isPrimary: boolean;
}

export interface FamilyView {
  id: string;
  name: string;
  createdAt: Date;
  updatedAt: Date;
  members: MemberView[];
  /** Every member, active or not — children without email included. */
  memberCount: number;
  /** Members who count toward the household today. */
  activeMemberCount: number;
}

export interface MemberInput {
  name: string;
  email?: string | null;
  phone?: string | null;
  relationship?: string | null;
}

const toMemberView = (m: MemberRow): MemberView => ({
  id: m.id,
  name: m.name,
  email: m.email,
  phone: m.phone,
  relationship: m.relationship,
  isActive: m.isActive,
  isPrimary: m.isPrimary,
});

function toFamilyView(family: FamilyRow, members: MemberRow[]): FamilyView {
  return {
    id: family.id,
    name: family.name,
    createdAt: family.createdAt,
    updatedAt: family.updatedAt,
    members: members.map(toMemberView),
    memberCount: members.length,
    activeMemberCount: members.filter((m) => m.isActive).length,
  };
}

/** The only way this module reaches a family: by id AND owner, together. */
async function ownedFamily(
  familyId: string,
  ownerId: string,
): Promise<FamilyRow | null> {
  const [row] = await getDb()
    .select()
    .from(families)
    .where(and(eq(families.id, familyId), eq(families.ownerId, ownerId)))
    .limit(1);
  return row ?? null;
}

async function membersOf(familyId: string): Promise<MemberRow[]> {
  return getDb()
    .select()
    .from(familyMembers)
    .where(eq(familyMembers.familyId, familyId))
    .orderBy(asc(familyMembers.createdAt), asc(familyMembers.id));
}

/**
 * A creation attempt, which can fail for a reason that has nothing to do with
 * the name that was typed.
 *
 * The refusal is in the return type for the reason KAN-16 gave for
 * `CreateEventResult`: a plain `FamilyView` would leave each caller to run the
 * role check itself, and the second caller is the one that forgets. This does
 * not typecheck unless the refusal is handled.
 */
export type CreateFamilyResult =
  | { ok: true; value: FamilyView }
  | { ok: false; reason: "FORBIDDEN" };

/**
 * Start a household.
 *
 * The role gate (`family:manage`) sits here, at the point where household
 * management *begins*, and deliberately not on the reads and writes of a
 * household that already exists. Those are guarded by `ownedFamily` — by
 * `owner_id`, which is a strictly stronger condition than any role: it admits
 * exactly one account rather than a class of them. Adding a role check in
 * front of an ownership check would be a second, weaker lock on a door that is
 * already bolted, and it would invite the reading that the role is what grants
 * the access.
 *
 * Every role currently holds `family:manage` — an administrator has relatives
 * too. The check earns its place by making the capability a single fact in
 * `auth/permissions` rather than an assumption spread across this module.
 */
export async function createFamily(
  ownerId: string,
  name: string,
): Promise<CreateFamilyResult> {
  const permitted = await requirePermission(ownerId, "family:manage");
  if (!permitted.ok) return permitted;

  const [family] = await getDb()
    .insert(families)
    .values({ ownerId, name })
    .returning();
  return { ok: true, value: toFamilyView(family, []) };
}

/**
 * The caller's own households. Ad-hoc rows are excluded: they exist only so an
 * unlisted guest arriving through a general link still gets a household
 * identifier, and they belong to nobody's family list.
 */
export async function listFamilies(ownerId: string): Promise<FamilyView[]> {
  const rows = await getDb()
    .select()
    .from(families)
    .where(and(eq(families.ownerId, ownerId), eq(families.isAdHoc, false)))
    .orderBy(asc(families.createdAt), asc(families.id));

  const views: FamilyView[] = [];
  for (const family of rows) {
    views.push(toFamilyView(family, await membersOf(family.id)));
  }
  return views;
}

export type Found<T> = { ok: true; value: T } | { ok: false; reason: "NOT_FOUND" };

const missing = { ok: false as const, reason: "NOT_FOUND" as const };

/**
 * One family, with its members and the events it has already been invited to,
 * so a host can tell whether they have included this household already
 * instead of creating a duplicate.
 */
export async function getFamily(
  familyId: string,
  ownerId: string,
): Promise<Found<FamilyView & { invitedEvents: { id: string; title: string }[] }>> {
  const family = await ownedFamily(familyId, ownerId);
  if (!family) return missing;

  const invited = await getDb()
    .selectDistinct({ id: events.id, title: events.title })
    .from(invitations)
    .innerJoin(events, eq(events.id, invitations.eventId))
    .where(and(eq(invitations.familyId, familyId), isNull(invitations.revokedAt)))
    .orderBy(asc(events.title));

  return {
    ok: true,
    value: {
      ...toFamilyView(family, await membersOf(familyId)),
      invitedEvents: invited,
    },
  };
}

export async function renameFamily(
  familyId: string,
  ownerId: string,
  name: string,
): Promise<Found<FamilyView>> {
  const family = await ownedFamily(familyId, ownerId);
  if (!family) return missing;

  const [updated] = await getDb()
    .update(families)
    .set({ name, updatedAt: sql`now()` })
    .where(eq(families.id, familyId))
    .returning();

  return { ok: true, value: toFamilyView(updated, await membersOf(familyId)) };
}

export async function deleteFamily(
  familyId: string,
  ownerId: string,
): Promise<Found<{ id: string }>> {
  const family = await ownedFamily(familyId, ownerId);
  if (!family) return missing;

  await getDb().delete(families).where(eq(families.id, familyId));
  return { ok: true, value: { id: familyId } };
}

/**
 * Add somebody to a household.
 *
 * **The first member added is the household's main member**, which for a
 * quick-added household is the only member. That is the whole default: the main
 * member's credential may set every member's attendance, so somebody has to
 * hold it, and the first person the host names is the best guess available
 * without asking. The host can move it afterwards, and moving it reissues no
 * links — the scope is read off this flag when a credential is resolved.
 *
 * "First" means first *that still counts*: a household whose only member has
 * been retired has no main member, and the next person added becomes one.
 *
 * The claim is a second statement rather than a value in the insert, and it is
 * allowed to lose. Deciding the flag from a read would mean two members added
 * at the same instant both computing `true`, and the partial unique index
 * turning the second one's insert — the member themselves — into a failure.
 * Claiming afterwards, with the conflict swallowed, means the loser is simply
 * not the main member, which is the right answer and not an error.
 */
export async function addMember(
  familyId: string,
  ownerId: string,
  input: MemberInput,
): Promise<Found<MemberView>> {
  const family = await ownedFamily(familyId, ownerId);
  if (!family) return missing;

  const [member] = await getDb()
    .insert(familyMembers)
    .values({
      familyId,
      name: input.name,
      email: input.email ?? null,
      phone: input.phone ?? null,
      relationship: input.relationship ?? null,
    })
    .returning();

  const claimed = await claimMainMember(familyId, member.id);

  return { ok: true, value: toMemberView({ ...member, isPrimary: claimed }) };
}

/**
 * Make this member the household's main member if nobody holds it, and say
 * whether that happened. A unique violation means somebody else got there
 * first, which is a decided outcome rather than a fault.
 */
async function claimMainMember(
  familyId: string,
  memberId: string,
): Promise<boolean> {
  try {
    const updated = await getDb()
      .update(familyMembers)
      .set({ isPrimary: true })
      .where(
        and(
          eq(familyMembers.id, memberId),
          sql`not exists (
            select 1 from ${familyMembers} existing
             where existing.family_id = ${familyId}
               and existing.is_primary
               and existing.is_active
          )`,
        ),
      )
      .returning({ id: familyMembers.id });
    return updated.length > 0;
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return false;
    throw error;
  }
}

/** A member reachable only through a family the caller owns. */
async function ownedMember(
  familyId: string,
  memberId: string,
  ownerId: string,
): Promise<MemberRow | null> {
  const [row] = await getDb()
    .select({ member: familyMembers })
    .from(familyMembers)
    .innerJoin(families, eq(families.id, familyMembers.familyId))
    .where(
      and(
        eq(familyMembers.id, memberId),
        eq(familyMembers.familyId, familyId),
        eq(families.ownerId, ownerId),
      ),
    )
    .limit(1);
  return row?.member ?? null;
}

export async function updateMember(
  familyId: string,
  memberId: string,
  ownerId: string,
  patch: Partial<MemberInput> & { isActive?: boolean },
): Promise<Found<MemberView>> {
  const member = await ownedMember(familyId, memberId, ownerId);
  if (!member) return missing;

  const [updated] = await getDb()
    .update(familyMembers)
    .set({ ...patch, updatedAt: sql`now()` })
    .where(eq(familyMembers.id, memberId))
    .returning();

  return { ok: true, value: toMemberView(updated) };
}

export type RemoveMemberOutcome =
  | { ok: true; outcome: "DELETED"; member: MemberView }
  | { ok: true; outcome: "DEACTIVATED"; member: MemberView }
  | { ok: false; reason: "NOT_FOUND" };

/**
 * Removing a member is two different operations depending on history, and the
 * difference matters more than it looks.
 *
 * A member nobody has ever counted at an event is just a mistake in the
 * household list: delete the row. A member named on an RSVP is part of a
 * historical record — "4 attending: Asha, Dev, Mira, Ravi" — and hard-deleting
 * them rewrites what the host was told at the time. Those rows are deactivated:
 * they stop counting toward future invitations and stay intelligible in past
 * ones.
 *
 * "Referenced by an RSVP" is decided on two things since KAN-44, and the first
 * is now the usual one:
 *
 *   - an **`rsvp_attendance`** row, which *is* this member's own answer to an
 *     event. Hard-deleting the member would cascade that answer away and the
 *     host's headcount would quietly drop by one, with no record of whose
 *     answer went missing.
 *   - **`rsvp_attendees.family_member_id`**, which the party-size path
 *     populates from the answering household's active members. It is still the
 *     record for unlisted guests and for answers given before this ticket.
 *
 * Both are identity, not spelling, and both directions of that matter in a
 * product about families:
 *
 *   - two members called "Ravi Patel" are the normal case, not a corner one,
 *     and deleting the namesake the RSVP never counted must not retire the one
 *     it did; and
 *   - a member who was counted and has since been renamed is still part of the
 *     historical record, even though their row no longer spells what the RSVP
 *     says.
 *
 * The FK is nullable because attendees are free text: an ad-hoc household has
 * no members, and any household may name a cousin who is not on its list. A
 * name match is kept as a *fallback*, and only for rows whose
 * `family_member_id` is null — rows written before the column was populated.
 * Scoping the fallback that way is what makes it safe: a row that knows which
 * member it means is never second-guessed by its spelling.
 */
export async function removeMember(
  familyId: string,
  memberId: string,
  ownerId: string,
): Promise<RemoveMemberOutcome> {
  const member = await ownedMember(familyId, memberId, ownerId);
  if (!member) return { ok: false, reason: "NOT_FOUND" };

  const answered = await getDb()
    .select({ id: rsvpAttendance.id })
    .from(rsvpAttendance)
    .where(eq(rsvpAttendance.familyMemberId, memberId))
    .limit(1);

  const referenced = answered.length > 0 ? answered : await getDb()
    .select({ id: rsvpAttendees.id })
    .from(rsvpAttendees)
    .innerJoin(rsvps, eq(rsvps.id, rsvpAttendees.rsvpId))
    .where(
      and(
        eq(rsvps.familyId, familyId),
        or(
          eq(rsvpAttendees.familyMemberId, memberId),
          and(
            isNull(rsvpAttendees.familyMemberId),
            eq(rsvpAttendees.name, member.name),
          ),
        ),
      ),
    )
    .limit(1);

  if (referenced.length > 0) {
    const [updated] = await getDb()
      .update(familyMembers)
      .set({ isActive: false, updatedAt: sql`now()` })
      .where(eq(familyMembers.id, memberId))
      .returning();
    return { ok: true, outcome: "DEACTIVATED", member: toMemberView(updated) };
  }

  await getDb().delete(familyMembers).where(eq(familyMembers.id, memberId));
  return { ok: true, outcome: "DELETED", member: toMemberView(member) };
}
