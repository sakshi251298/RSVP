import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { events, EVENT_STATUSES } from "@/db/schema";
import { deriveToken, hashToken } from "@/lib/tokens";
import { requireVerified } from "@/services/email-verification";
import { requirePermission } from "@/services/authorization";
import { storedDescriptionForColumn } from "@/domain/rich-text";

/**
 * The event record — deliberately thin.
 *
 * KAN-4 needs exactly enough of an event to hang an invitation on: who is
 * hosting, what it is called, when it starts, in which time zone the RSVP
 * deadline is judged, how large a party may be, and whether it is live. Event
 * authoring — rich-text description, flyer upload, theming, publishing
 * workflow — is Phase 2. The columns for those already exist in the baseline
 * schema and are simply not written here.
 *
 * Like `services/families`, every function takes the calling user's id and
 * scopes its own query by `host_id`. There is no unscoped read of an event in
 * this module, so a future route cannot forget the check. Another host's event
 * is reported as missing, not forbidden: confirming the id exists would already
 * leak that somebody is hosting something.
 */

export type EventRow = typeof events.$inferSelect;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export interface EventInput {
  title: string;
  startsAt?: Date | null;
  endsAt?: Date | null;
  timezone: string;
  rsvpDeadline?: Date | null;
  maxPartySize?: number | null;
  status?: EventStatus;
  location?: string | null;
  description?: string | null;
  /**
   * The host's accent colour, `#rrggbb`. Normalise with `parseThemeColor`
   * before it reaches here: anything else is stored and then ignored by every
   * reader, which is a colour the host believes they chose and cannot see.
   */
  themeColor?: string | null;
}

export interface EventView {
  id: string;
  hostId: string;
  /**
   * The general shareable link's token — the second of KAN-4's two link kinds.
   *
   * Per-household invitation links suit a private gathering: each household
   * gets its own, and one household cannot reach another's. The general link
   * suits a community event the host posts publicly, where pre-listing every
   * household is impossible. Both exist deliberately; a guest arriving through
   * the general link becomes an ad-hoc household on submission (KAN-5), which
   * is what keeps one-answer-per-household true for people nobody listed.
   *
   * Host-only field: it is returned by the host's own event reads, never by a
   * public endpoint.
   */
  generalLinkToken: string | null;
  title: string;
  description: string | null;
  location: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  timezone: string;
  rsvpDeadline: Date | null;
  maxPartySize: number | null;
  /** `#rrggbb`, or null for the app's own accent. See `lib/event-theme`. */
  themeColor: string | null;
  status: EventStatus;
  createdAt: Date;
  updatedAt: Date;
}

export type Found<T> = { ok: true; value: T } | { ok: false; reason: "NOT_FOUND" };

const missing = { ok: false as const, reason: "NOT_FOUND" as const };

/**
 * The event's general link, recomputed from the row every time it is read. The
 * host sees the same link on every read, and nothing usable sits in the
 * database. Null when the event has no general link at all, which the hash
 * column (nullable) is the record of.
 */
export function generalLinkTokenFor(event: EventRow): string | null {
  if (event.generalLinkTokenHash === null) return null;
  return deriveToken("event-general", event.id, event.generalLinkTokenVersion);
}

export function toEventView(event: EventRow): EventView {
  return {
    id: event.id,
    hostId: event.hostId,
    generalLinkToken: generalLinkTokenFor(event),
    title: event.title,
    description: event.description,
    location: event.location,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    timezone: event.timezone,
    rsvpDeadline: event.rsvpDeadline,
    maxPartySize: event.maxPartySize,
    themeColor: event.themeColor,
    status: event.status,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt,
  };
}

/**
 * The only way this module reaches an event: by id AND host, together. Shared
 * with `services/invitations`, which must make the same check before it will
 * create an invitation on an event.
 */
export async function hostedEvent(
  eventId: string,
  hostId: string,
): Promise<EventRow | null> {
  const [row] = await getDb()
    .select()
    .from(events)
    .where(
      and(
        eq(events.id, eventId),
        eq(events.hostId, hostId),
        isNull(events.deletedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * The result of a creation attempt, which can now fail for a reason that has
 * nothing to do with the event.
 *
 * A plain `EventView` return would have left the route to make the
 * verification check itself, and a second route that creates an event — a
 * server action behind a host page, say — would have had to remember to repeat
 * it. A refusal in the return type cannot be forgotten: it does not typecheck.
 */
export type CreateEventResult =
  | { ok: true; value: EventView }
  | { ok: false; reason: "EMAIL_UNVERIFIED" | "FORBIDDEN" };

/**
 * Every event gets its general link at creation. Issuing it eagerly, rather
 * than on a later "enable sharing" call, means the host never has to think
 * about which link kind exists — and it means a host who only ever posts
 * publicly needs no invitation records at all.
 *
 * **Two gates, in front of the insert, both independent of the input.**
 *
 *   - `event:host` — does this account's role permit hosting at all? Every
 *     role in `USER_ROLES` currently holds it, so today this refuses nobody;
 *     it is here because "may you run this kind of operation" is a question
 *     with one answer in one place (`auth/permissions`), and the alternative
 *     is a future restricted role that has to be remembered at each of the
 *     sites that create an event.
 *   - `requireVerified` — has the address been proved? Creating an event is
 *     the first step of reaching other people, since the general link is
 *     issued here and is shareable the moment it exists, so the gate sits in
 *     front of the insert rather than in front of the invite alone.
 *
 * Neither substitutes for the other and both are reported separately, so a
 * caller can say which thing is wrong. Note that neither is about *ownership*:
 * `host_id` is what decides whose event this is, and that is settled by the
 * insert below rather than by any check — a host can only ever create their
 * own.
 */
export async function createEvent(
  hostId: string,
  input: EventInput,
): Promise<CreateEventResult> {
  const permitted = await requirePermission(hostId, "event:host");
  if (!permitted.ok) return permitted;

  const verified = await requireVerified(hostId);
  if (!verified.ok) return verified;

  // The id is minted here rather than by the database default because the token
  // is derived from it: we need the id before the row exists to compute the hash
  // the row is inserted with. Postgres' gen_random_uuid() and node's randomUUID()
  // are both UUIDv4 — same column, same shape, same uniqueness.
  const id = randomUUID();
  const generalLinkToken = deriveToken("event-general", id, 1);

  const [event] = await getDb()
    .insert(events)
    .values({
      id,
      hostId,
      generalLinkTokenVersion: 1,
      generalLinkTokenHash: hashToken(generalLinkToken),
      title: input.title,
      // Sanitised here as well as in the host form's action, because this
      // module is also what the JSON API writes through, and the column
      // must never hold markup a guest's browser would run. See
      // `domain/rich-text`.
      description: storedDescriptionForColumn(input.description),
      location: input.location ?? null,
      startsAt: input.startsAt ?? null,
      endsAt: input.endsAt ?? null,
      timezone: input.timezone,
      rsvpDeadline: input.rsvpDeadline ?? null,
      maxPartySize: input.maxPartySize ?? null,
      themeColor: input.themeColor ?? null,
      status: input.status ?? "DRAFT",
    })
    .returning();

  return { ok: true, value: toEventView(event) };
}

export async function listEvents(hostId: string): Promise<EventView[]> {
  const rows = await getDb()
    .select()
    .from(events)
    .where(and(eq(events.hostId, hostId), isNull(events.deletedAt)))
    .orderBy(asc(events.createdAt), asc(events.id));

  return rows.map(toEventView);
}

export async function getEvent(
  eventId: string,
  hostId: string,
): Promise<Found<EventView>> {
  const event = await hostedEvent(eventId, hostId);
  if (!event) return missing;
  return { ok: true, value: toEventView(event) };
}

export type EventUpdate = Partial<EventInput>;

export type UpdateEventResult =
  | { ok: true; value: EventView }
  | { ok: false; reason: "NOT_FOUND" }
  | { ok: false; reason: "INVALID_DATES"; message: string };

/**
 * Change an event the caller hosts — including cancelling it.
 *
 * Cancellation is a status, not a deletion, and that is the point: the event
 * still exists, so everyone already invited can open their link and read that
 * it is off, and the host keeps the guest list. The refusals that follow from
 * the status live where they already lived — `inviteFamily` turns away new
 * households, `validateRsvp` turns away new and changed answers — so this
 * function writes one column and changes nothing about how those are enforced.
 *
 * Cancelling is reversible for the same reason. An event that was called off
 * and is back on is an ordinary thing to happen, and nothing here is destroyed
 * in the meantime.
 *
 * Partial: a field that was not sent is not touched. `undefined` means "leave
 * it", `null` means "clear it", which is why the input type distinguishes them.
 */
export async function updateEvent(
  eventId: string,
  hostId: string,
  input: EventUpdate,
): Promise<UpdateEventResult> {
  const existing = await hostedEvent(eventId, hostId);
  if (!existing) return missing;

  // Date ordering is judged on the event as it will be, not on the fields that
  // happened to arrive: moving the start alone must not leave a deadline
  // stranded after it.
  const startsAt = input.startsAt === undefined ? existing.startsAt : input.startsAt;
  const endsAt = input.endsAt === undefined ? existing.endsAt : input.endsAt;
  const rsvpDeadline =
    input.rsvpDeadline === undefined ? existing.rsvpDeadline : input.rsvpDeadline;

  if (startsAt && rsvpDeadline && rsvpDeadline > startsAt) {
    return {
      ok: false,
      reason: "INVALID_DATES",
      message: "The RSVP deadline must not be after the event starts.",
    };
  }
  if (startsAt && endsAt && endsAt < startsAt) {
    return {
      ok: false,
      reason: "INVALID_DATES",
      message: "The event cannot end before it starts.",
    };
  }

  const changes: Partial<typeof events.$inferInsert> = { updatedAt: new Date() };
  if (input.title !== undefined) changes.title = input.title;
  if (input.description !== undefined)
    changes.description = storedDescriptionForColumn(input.description);
  if (input.location !== undefined) changes.location = input.location;
  if (input.startsAt !== undefined) changes.startsAt = input.startsAt;
  if (input.endsAt !== undefined) changes.endsAt = input.endsAt;
  if (input.timezone !== undefined) changes.timezone = input.timezone;
  if (input.rsvpDeadline !== undefined) changes.rsvpDeadline = input.rsvpDeadline;
  if (input.maxPartySize !== undefined) changes.maxPartySize = input.maxPartySize;
  if (input.themeColor !== undefined) changes.themeColor = input.themeColor;
  if (input.status !== undefined) changes.status = input.status;

  const [updated] = await getDb()
    .update(events)
    .set(changes)
    .where(and(eq(events.id, eventId), eq(events.hostId, hostId), isNull(events.deletedAt)))
    .returning();

  if (!updated) return missing;
  return { ok: true, value: toEventView(updated) };
}
