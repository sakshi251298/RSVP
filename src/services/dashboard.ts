import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { families, invitations, rsvpAttendees, rsvps } from "@/db/schema";
import { deriveToken } from "@/lib/tokens";
import { hostedEvent, toEventView, type EventView } from "@/services/events";
import { summarize, type DashboardSummary } from "@/domain/headcount";
import type { RSVP_STATUSES } from "@/db/schema";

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

/** A household's answer as the host reads it. `null` means "has not answered". */
export interface HouseholdRow {
  invitationId: string;
  familyId: string;
  householdName: string;
  /** True for a household that arrived through the general link. */
  isAdHoc: boolean;
  status: RsvpStatus | null;
  /** People, including the person who answered. Null until they answer. */
  partySize: number | null;
  attendeeNames: string[];
  message: string | null;
  /** When this household last changed its answer; null if it never has. */
  respondedAt: Date | null;
  invitedAt: Date;
  /** The household's own invitation link, for the host to re-send or copy. */
  invitationToken: string;
  invitationPath: string;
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

  return rows.map(({ invitation, family, rsvp }) => {
    const token = deriveToken("invitation", invitation.id, invitation.tokenVersion);
    return {
      invitationId: invitation.id,
      familyId: family.id,
      householdName: family.name,
      isAdHoc: family.isAdHoc,
      status: rsvp ? (rsvp.status as RsvpStatus) : null,
      partySize: rsvp ? rsvp.partySize : null,
      attendeeNames: rsvp ? (namesByRsvp.get(rsvp.id) ?? []) : [],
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
  const header = [
    "Household",
    "Status",
    "Party size",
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
      row.partySize === null ? "" : String(row.partySize),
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
      summary: summarize(all),
      filter: {
        query: filter.query?.trim() || null,
        statuses: filter.statuses ?? null,
        matchedHouseholds: shown.length,
      },
    },
  };
}
