import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  families,
  familyMembers,
  invitations,
  rsvpAttendance,
  rsvpAttendees,
  rsvps,
} from "@/db/schema";
import { deriveToken } from "@/lib/tokens";
import { hostedEvent, toEventView, type EventView } from "@/services/events";
import {
  householdStatus,
  peopleIn,
  summarize,
  type CountableResponse,
  type DashboardSummary,
} from "@/domain/headcount";
import type { ANSWER_SHAPES, RSVP_STATUSES } from "@/db/schema";

/**
 * What the host sees: one row per household, and the numbers they will read out
 * to a caterer.
 *
 * Same discipline as `services/families` and `services/events` — the only way
 * into an event here is `hostedEvent(eventId, hostId)`, which scopes by host in
 * the query itself. A route that forgot a check still could not read another
 * host's guest list.
 *
 * THE rule of this module: **nothing is counted that was not read just now.**
 * There is no counter column and no increment on write. A stored counter has to
 * be decremented correctly on every status change, party-size edit, invitation
 * revocation and event cancellation, and the first path that forgets silently
 * corrupts the one number the host trusts most. Derivation cannot drift. If this
 * ever gets slow the answer is an index, or a materialized view with an explicit
 * refresh contract — never a hand-maintained counter.
 */

export type RsvpStatus = (typeof RSVP_STATUSES)[number];
export type AnswerShape = (typeof ANSWER_SHAPES)[number];

/**
 * One named person's own answer, as the host reads it.
 *
 * This is what "the dashboard still shows one row per household" costs and
 * buys: the row is still the household, and the people are inside it.
 */
export interface MemberAttendance {
  memberId: string;
  name: string;
  /** True for the household's main member — the one who may answer for the rest. */
  isPrimary: boolean;
  /** Removed from the household after answering; the answer still counts. */
  retired: boolean;
  status: RsvpStatus;
  /** When this person's state was last written, by whoever wrote it. */
  setAt: Date;
}

/**
 * One person in a listed household, answered or not. `status` is null for
 * somebody who has not replied: silence is its own state on this screen, and
 * never a fourth answer.
 */
export interface MemberState {
  memberId: string;
  name: string;
  isPrimary: boolean;
  status: RsvpStatus | null;
  /**
   * Retired rather than deleted: the person was removed after their answer was
   * counted, so the answer stays and the host is told they are gone.
   */
  retired: boolean;
}

/**
 * How far a household has got, by person.
 *
 * `UNLISTED` is a household with no members to be partly anything: an unlisted
 * guest answered once, for themselves, with a number.
 */
export type Completion = "NONE" | "PARTIAL" | "ALL" | "UNLISTED";

/** A household's answer as the host reads it. `null` means "has not answered". */
export interface HouseholdRow {
  invitationId: string;
  familyId: string;
  householdName: string;
  /** True for a household that arrived through the general link. */
  isAdHoc: boolean;
  /**
   * The household in one word. Derived from its members for a listed
   * household — anybody coming makes it YES — and never a headcount.
   */
  status: RsvpStatus | null;
  /** Which shape this household's answer is, or null until it answers. */
  answerShape: AnswerShape | null;
  /**
   * The number an unlisted guest typed. **Null for a listed household**, whose
   * people are counted rather than declared — read `confirmed` instead.
   */
  partySize: number | null;
  /** Each named person's own answer, oldest member first. Empty for an unlisted guest. */
  attendance: MemberAttendance[];
  /**
   * Every person the host is waiting on or has heard from, in the household's
   * own order. Empty for an unlisted guest.
   */
  members: MemberState[];
  /** Names of the people who have not replied. Retired members are never waited on. */
  unanswered: string[];
  completion: Completion;
  /** Members who have replied, and all members shown. */
  answeredMembers: number;
  totalMembers: number;
  /** People from this household who said yes. The caterer's number for this row. */
  confirmed: number;
  /** People from this household who said maybe. Never folded into `confirmed`. */
  tentative: number;
  /** Who is coming or might: member names for a listed household, typed names for a guest. */
  attendeeNames: string[];
  message: string | null;
  /** When this household last changed its answer; null if it never has. */
  respondedAt: Date | null;
  invitedAt: Date;
  /** The household's own invitation link, for the host to re-send or copy. */
  invitationToken: string;
  invitationPath: string;
}

/**
 * What the headcount arithmetic needs from one row, and nothing else.
 *
 * The summary is computed from the same rows the host is looking at — see the
 * rule at the top of this module — so this is a projection, never a second
 * query.
 */
export function countable(row: HouseholdRow): CountableResponse {
  return row.answerShape === "PARTY_SIZE"
    ? { shape: "PARTY_SIZE", status: row.status, partySize: row.partySize }
    : { shape: "PER_MEMBER", attendance: row.attendance.map((a) => a.status) };
}

export async function householdRows(eventId: string): Promise<HouseholdRow[]> {
  const db = getDb();

  /**
   * Revoked invitations are absent from this list and therefore from every
   * figure derived from it. Un-inviting a household that had already said yes
   * is precisely the path a counter forgets; here there is nothing to forget,
   * because the row simply is not read.
   */
  const rows = await db
    .select({
      invitation: invitations,
      family: families,
      rsvp: rsvps,
    })
    .from(invitations)
    .innerJoin(families, eq(families.id, invitations.familyId))
    .leftJoin(
      rsvps,
      and(eq(rsvps.eventId, invitations.eventId), eq(rsvps.familyId, invitations.familyId)),
    )
    .where(and(eq(invitations.eventId, eventId), isNull(invitations.revokedAt)))
    .orderBy(asc(invitations.createdAt), asc(invitations.id));

  const rsvpIds = rows.map((r) => r.rsvp?.id).filter((id): id is string => !!id);

  const attendees = rsvpIds.length
    ? await db
        .select({
          rsvpId: rsvpAttendees.rsvpId,
          name: rsvpAttendees.name,
        })
        .from(rsvpAttendees)
        .where(inArray(rsvpAttendees.rsvpId, rsvpIds))
        .orderBy(asc(rsvpAttendees.position), asc(rsvpAttendees.id))
    : [];

  const namesByRsvp = new Map<string, string[]>();
  for (const attendee of attendees) {
    const list = namesByRsvp.get(attendee.rsvpId) ?? [];
    list.push(attendee.name);
    namesByRsvp.set(attendee.rsvpId, list);
  }

  /**
   * The per-person answers, read in the same request as the rows they belong
   * to. Oldest member first — the same order the household page lists them in,
   * so the host reads one household the same way everywhere.
   */
  const attendance = rsvpIds.length
    ? await db
        .select({
          rsvpId: rsvpAttendance.rsvpId,
          memberId: rsvpAttendance.familyMemberId,
          name: familyMembers.name,
          isPrimary: familyMembers.isPrimary,
          isActive: familyMembers.isActive,
          status: rsvpAttendance.status,
          setAt: rsvpAttendance.setAt,
          createdAt: familyMembers.createdAt,
        })
        .from(rsvpAttendance)
        .innerJoin(
          familyMembers,
          eq(familyMembers.id, rsvpAttendance.familyMemberId),
        )
        .where(inArray(rsvpAttendance.rsvpId, rsvpIds))
        .orderBy(asc(familyMembers.createdAt), asc(familyMembers.id))
    : [];

  /**
   * Everybody the host could be waiting on, in household order. Retired members
   * are read too, but only shown when their answer exists: one who never
   * answered is not somebody the host is waiting for.
   */
  const familyIds = [...new Set(rows.map((r) => r.family.id))];
  const roster = familyIds.length
    ? await db
        .select({
          id: familyMembers.id,
          familyId: familyMembers.familyId,
          name: familyMembers.name,
          isPrimary: familyMembers.isPrimary,
          isActive: familyMembers.isActive,
        })
        .from(familyMembers)
        .where(inArray(familyMembers.familyId, familyIds))
        .orderBy(asc(familyMembers.createdAt), asc(familyMembers.id))
    : [];
  const rosterByFamily = new Map<string, typeof roster>();
  for (const member of roster) {
    const list = rosterByFamily.get(member.familyId) ?? [];
    list.push(member);
    rosterByFamily.set(member.familyId, list);
  }

  const attendanceByRsvp = new Map<string, MemberAttendance[]>();
  for (const row of attendance) {
    const list = attendanceByRsvp.get(row.rsvpId) ?? [];
    list.push({
      memberId: row.memberId,
      name: row.name,
      isPrimary: row.isPrimary,
      retired: !row.isActive,
      status: row.status as RsvpStatus,
      setAt: row.setAt,
    });
    attendanceByRsvp.set(row.rsvpId, list);
  }

  return rows.map(({ invitation, family, rsvp }) => {
    const token = deriveToken("invitation", invitation.id, invitation.tokenVersion);
    const shape = rsvp ? (rsvp.answerShape as AnswerShape) : null;
    const perMember = rsvp ? (attendanceByRsvp.get(rsvp.id) ?? []) : [];

    /**
     * A listed household's figures come from its members; an unlisted guest's
     * from the number they typed. Both go through `domain/headcount`, so the
     * row and the summary cannot disagree about one household.
     */
    const counted: CountableResponse =
      shape === "PARTY_SIZE"
        ? {
            shape: "PARTY_SIZE",
            status: rsvp ? (rsvp.status as RsvpStatus) : null,
            partySize: rsvp ? rsvp.partySize : null,
          }
        : { shape: "PER_MEMBER", attendance: perMember.map((a) => a.status) };
    const people = peopleIn(counted);

    const answerById = new Map(perMember.map((a) => [a.memberId, a]));
    const members: MemberState[] =
      shape === "PARTY_SIZE" || family.isAdHoc
        ? []
        : (rosterByFamily.get(family.id) ?? [])
            .filter((m) => m.isActive || answerById.has(m.id))
            .map((m) => ({
              memberId: m.id,
              name: m.name,
              isPrimary: m.isPrimary,
              status: (answerById.get(m.id)?.status ?? null) as RsvpStatus | null,
              retired: !m.isActive,
            }));
    const unanswered = members
      .filter((m) => m.status === null && !m.retired)
      .map((m) => m.name);
    const answeredMembers = members.filter((m) => m.status !== null).length;
    const completion: Completion =
      shape === "PARTY_SIZE" || family.isAdHoc
        ? "UNLISTED"
        : answeredMembers === 0
          ? "NONE"
          : unanswered.length > 0
            ? "PARTIAL"
            : "ALL";

    return {
      invitationId: invitation.id,
      familyId: family.id,
      householdName: family.name,
      isAdHoc: family.isAdHoc,
      // Derived for a listed household, which has no status of its own: an
      // unanswered household reads `null` whether the row exists or not.
      status: rsvp ? householdStatus(counted) : null,
      answerShape: shape,
      // Never the stored column for a listed household: it is NULL there, and
      // a reader that trusted it would quietly report nobody coming.
      partySize: shape === "PARTY_SIZE" && rsvp ? rsvp.partySize : null,
      attendance: perMember,
      members,
      unanswered,
      completion,
      answeredMembers,
      totalMembers: members.length,
      confirmed: people.confirmed,
      tentative: people.tentative,
      attendeeNames:
        shape === "PARTY_SIZE"
          ? rsvp
            ? (namesByRsvp.get(rsvp.id) ?? [])
            : []
          : perMember
              .filter((a) => a.status !== "NO")
              .map((a) => a.name),
      message: rsvp ? rsvp.message : null,
      respondedAt: rsvp ? rsvp.updatedAt : null,
      invitedAt: invitation.createdAt,
      invitationToken: token,
      invitationPath: `/invite/${token}`,
    };
  });
}

/** "PENDING" is a filter value, not a stored status: it means "has not answered". */
export type StatusFilter = RsvpStatus | "PENDING" | "PARTIAL";

/**
 * "PARTIAL" is the other half of "who have I not heard from": a listed
 * household with some people answered and some not. It is not a status either;
 * it is a union with the others, so `PENDING,PARTIAL` is everybody outstanding.
 */
export const STATUS_FILTERS: StatusFilter[] = [
  "YES",
  "NO",
  "MAYBE",
  "PENDING",
  "PARTIAL",
];

export interface DashboardFilter {
  /** Free text across household name, guest names and the household's message. */
  query?: string | null;
  statuses?: StatusFilter[] | null;
}

export interface AppliedFilter {
  query: string | null;
  statuses: StatusFilter[] | null;
  /** How many households the host is looking at — never a headcount. */
  matchedHouseholds: number;
}

/**
 * Search is a host squinting at a list, not a query language: one box, matched
 * case-insensitively against the three things they might remember — who the
 * household is, who it named, and what it said.
 */
function matches(row: HouseholdRow, needle: string): boolean {
  const haystack = [
    row.householdName,
    ...row.attendeeNames,
    // Every named person, not only the ones coming: a host searching for the
    // cousin who declined should still find the household they are in.
    ...row.attendance.map((a) => a.name),
    // And the ones who have not answered, who are exactly who gets searched for.
    ...row.members.map((m) => m.name),
    row.message ?? "",
  ]
    .join("\n")
    .toLowerCase();
  return haystack.includes(needle);
}

export function filterHouseholds(
  rows: HouseholdRow[],
  filter: DashboardFilter,
): HouseholdRow[] {
  const needle = filter.query?.trim().toLowerCase() ?? "";
  const statuses = filter.statuses ?? null;

  return rows.filter((row) => {
    if (
      statuses &&
      !statuses.includes(row.status ?? "PENDING") &&
      !(statuses.includes("PARTIAL") && row.completion === "PARTIAL")
    ) {
      return false;
    }
    if (needle && !matches(row, needle)) return false;
    return true;
  });
}

export interface DashboardView {
  event: EventView;
  /** The rows the host asked to see — filtered, if they filtered. */
  households: HouseholdRow[];
  /**
   * ALWAYS computed over every household invited to this event, never over the
   * filtered list. Narrowing the view is not a change to how many people are
   * coming, and a figure that moved when the host typed in the search box would
   * be the worst kind of wrong: quietly plausible.
   */
  summary: DashboardSummary;
  /**
   * Who the host has not heard from. People first, households second, and
   * never added together: two Novaks and two Patels are four people in two
   * households. Like the summary, over every invited household.
   */
  awaiting: Awaiting;
  filter: AppliedFilter;
}

export interface Awaiting {
  /** Named people with no answer, across listed households. */
  people: number;
  /** Listed households with at least one such person. */
  households: number;
  /** Of those households, how many have been heard from in part. */
  partlyAnswered: number;
}

export function awaitingFrom(rows: HouseholdRow[]): Awaiting {
  const out: Awaiting = { people: 0, households: 0, partlyAnswered: 0 };
  for (const row of rows) {
    if (row.unanswered.length === 0) continue;
    out.people += row.unanswered.length;
    out.households += 1;
    if (row.completion === "PARTIAL") out.partlyAnswered += 1;
  }
  return out;
}

export type Found<T> = { ok: true; value: T } | { ok: false; reason: "NOT_FOUND" };

/**
 * The guest list as a spreadsheet.
 *
 * Hosts print this, mail it to a caterer, or sort it by hand — so it is the
 * plain list, one row per household, with no totals row. The figures belong to
 * the dashboard, where they are labelled; a bare number at the bottom of a
 * column of households is exactly the confusion between households and people
 * that this product exists to remove.
 */
function csvField(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

const MEMBER_WORDS: Record<RsvpStatus, string> = {
  YES: "YES",
  NO: "NO",
  MAYBE: "MAYBE",
};

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function householdsCsv(rows: HouseholdRow[]): string {
  /**
   * One row per household still, with the people inside it: "Members" says each
   * person's own state, "Not yet answered" names who is left. An unlisted guest
   * has no members, so that cell says what it is — a number the guest typed —
   * rather than leaving a gap a reader would take for a mistake. Coming and
   * Maybe stay separate columns, counted in people.
   */
  const header = [
    "Household",
    "Kind",
    "Status",
    "Answered",
    "Coming",
    "Maybe",
    "Members",
    "Not yet answered",
    "Message",
    "Last updated",
  ];

  const lines = rows.map((row) => {
    const unlisted = row.completion === "UNLISTED";
    const members = unlisted
      ? [
          row.partySize === null
            ? "no party size given"
            : `party of ${row.partySize} (typed by the guest)`,
          ...(row.attendeeNames.length > 0
            ? [`: ${row.attendeeNames.join(", ")}`]
            : []),
        ].join("")
      : row.members
          .map(
            (m) =>
              `${m.name}: ${m.status === null ? "not yet answered" : MEMBER_WORDS[m.status]}${m.retired ? " (removed)" : ""}`,
          )
          .join("; ");
    return [
      row.householdName,
      unlisted ? "Unlisted" : "Listed",
      // A household that has not answered says so in words, rather than
      // leaving a blank cell the reader has to interpret.
      row.status ?? "PENDING",
      unlisted ? "" : `${row.answeredMembers} of ${row.totalMembers}`,
      row.status === null ? "" : String(row.confirmed),
      row.status === null ? "" : String(row.tentative),
      members,
      row.unanswered.join(", "),
      row.message ?? "",
      row.respondedAt ? row.respondedAt.toISOString() : "",
    ]
      .map(csvField)
      .join(",");
  });

  return [header.join(","), ...lines].join("\n") + "\n";
}

export async function eventDashboard(
  eventId: string,
  hostId: string,
  filter: DashboardFilter = {},
): Promise<Found<DashboardView>> {
  const event = await hostedEvent(eventId, hostId);
  if (!event) return { ok: false, reason: "NOT_FOUND" };

  const all = await householdRows(eventId);
  const shown = filterHouseholds(all, filter);

  return {
    ok: true,
    value: {
      event: toEventView(event),
      households: shown,
      // Derived here, from the rows this request just read. The summary and the
      // list cannot disagree, because they are the same data counted once.
      summary: summarize(all.map(countable)),
      awaiting: awaitingFrom(all),
      filter: {
        query: filter.query?.trim() || null,
        statuses: filter.statuses ?? null,
        matchedHouseholds: shown.length,
      },
    },
  };
}
