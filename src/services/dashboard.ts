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
  status: RsvpStatus;
  /** When this person's state was last written, by whoever wrote it. */
  setAt: Date;
}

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

  const attendanceByRsvp = new Map<string, MemberAttendance[]>();
  for (const row of attendance) {
    const list = attendanceByRsvp.get(row.rsvpId) ?? [];
    list.push({
      memberId: row.memberId,
      name: row.name,
      isPrimary: row.isPrimary,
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
export type StatusFilter = RsvpStatus | "PENDING";

export const STATUS_FILTERS: StatusFilter[] = ["YES", "NO", "MAYBE", "PENDING"];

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
    if (statuses && !statuses.includes(row.status ?? "PENDING")) return false;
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
  filter: AppliedFilter;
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

export function householdsCsv(rows: HouseholdRow[]): string {
  /**
   * "Party size" was one column because a household had one number. It no
   * longer does: a household can be two people coming and one unsure, and
   * either figure printed alone is a wrong number in a caterer's hand. So the
   * two are two columns, named for what they are.
   */
  const header = [
    "Household",
    "Status",
    "Coming",
    "Maybe",
    "Guests",
    "Message",
    "Last updated",
  ];

  const lines = rows.map((row) =>
    [
      row.householdName,
      // A household that has not answered says so in words, rather than
      // leaving a blank cell the reader has to interpret.
      row.status ?? "PENDING",
      row.status === null ? "" : String(row.confirmed),
      row.status === null ? "" : String(row.tentative),
      row.attendeeNames.join(", "),
      row.message ?? "",
      row.respondedAt ? row.respondedAt.toISOString() : "",
    ]
      .map(csvField)
      .join(","),
  );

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
      filter: {
        query: filter.query?.trim() || null,
        statuses: filter.statuses ?? null,
        matchedHouseholds: shown.length,
      },
    },
  };
}
