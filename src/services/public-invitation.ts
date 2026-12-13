import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import { getDb, type Executor } from "@/db/client";
import {
  events,
  families,
  familyMembers,
  invitations,
  rsvpAttendance,
  rsvpAttendees,
  rsvps,
  rsvpTokens,
} from "@/db/schema";
import type { ANSWER_SHAPES } from "@/db/schema";
import { deriveToken, hashToken } from "@/lib/tokens";

/**
 * The guest's side of the door: everything reachable with a link and no
 * account.
 *
 * A guest can arrive holding either of the two link kinds, and this module is
 * the single place that tells them apart:
 *
 *   - an **invitation token**, held by every member of an invited household.
 *     It admits the bearer to *view* the event. It is not the credential that
 *     authorizes an answer — `rsvp_tokens` is, and it goes to the household's
 *     owner alone. Nothing here ever hands an invitation-token bearer the
 *     household's response token; KAN-6 locks down the submit side.
 *   - the **event's general link**, posted publicly, held by nobody in
 *     particular. It belongs to no household, so a guest arriving on it gets an
 *     ad-hoc one created for them on submission.
 *
 * Both resolve to the same shape so the page and the endpoint behind it do not
 * each have to know the difference.
 */

export type EventRow = typeof events.$inferSelect;
export type InvitationRow = typeof invitations.$inferSelect;

export type ResolvedPublicToken =
  | {
      kind: "INVITATION";
      event: EventRow;
      invitation: InvitationRow;
      familyId: string;
      familyName: string;
    }
  | { kind: "GENERAL_LINK"; event: EventRow };

/**
 * A token to the thing it opens, or null.
 *
 * The lookup is by hash in both cases — the token itself is never stored. A
 * revoked invitation and a soft-deleted event both resolve to null, so a dead
 * link is indistinguishable from a wrong one, which is what a guessing
 * attacker should see.
 */
export async function resolvePublicToken(
  token: string,
): Promise<ResolvedPublicToken | null> {
  if (!token) return null;
  const tokenHash = hashToken(token);
  const db = getDb();

  const [invited] = await db
    .select({ invitation: invitations, event: events, familyName: families.name })
    .from(invitations)
    .innerJoin(events, eq(events.id, invitations.eventId))
    .innerJoin(families, eq(families.id, invitations.familyId))
    .where(
      and(
        eq(invitations.tokenHash, tokenHash),
        isNull(invitations.revokedAt),
        isNull(events.deletedAt),
      ),
    )
    .limit(1);

  if (invited) {
    return {
      kind: "INVITATION",
      event: invited.event,
      invitation: invited.invitation,
      familyId: invited.invitation.familyId,
      familyName: invited.familyName,
    };
  }

  const [general] = await db
    .select()
    .from(events)
    .where(
      and(eq(events.generalLinkTokenHash, tokenHash), isNull(events.deletedAt)),
    )
    .limit(1);

  return general ? { kind: "GENERAL_LINK", event: general } : null;
}

export interface PublicEventView {
  title: string;
  description: string | null;
  location: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  timezone: string;
  rsvpDeadline: Date | null;
  maxPartySize: number | null;
  status: EventRow["status"];
  /**
   * The host's artwork, and the first thing a guest sees. A public
   * object-storage URL, so it is no more secret than the page that shows it.
   *
   * It is here rather than fetched separately because of what "narrow" is
   * meant to mean. The narrowness of this view is about *power* — no host
   * identity, no guest list, no other household's answer, no token the caller
   * does not already hold — not about field count. The flyer and the accent
   * colour give away none of those, and leaving them out had a cost: the
   * implementer of the invitation page was correctly scoped out of this file
   * and worked around it with a third indexed token-hash lookup in
   * `src/app/invite/[token]/presentation.ts`, on a `force-dynamic` page that
   * already made two queries. KAN-37 deleted that module; this is where the
   * two fields belong.
   */
  flyerUrl: string | null;
  /**
   * The host's accent colour, as the hex string the column holds, or null.
   * Presentation and nothing else.
   *
   * It is handed over raw rather than parsed here because parsing it is a
   * security decision, not a formatting one, and it belongs next to the thing
   * that puts it in a `style` attribute: see the whitelist note on
   * `lib/event-theme`, which exists because a CSS custom property is a hole in
   * React's attribute escaping.
   */
  themeColor: string | null;
}

/**
 * Which credential the reader arrived on, and therefore what they may do:
 * `INVITATION` reads and nothing else, while `GENERAL_LINK` and `RESPONSE` may
 * also answer.
 */
export type PublicTokenKind = ResolvedPublicToken["kind"] | "RESPONSE";

/**
 * One of the household's people, with their own answer.
 *
 * `status` is null for somebody who has not said yet — the absence of a row,
 * not a fourth state. The ids are here because the form posts against them:
 * a name is not an identity in a family with two Ravis.
 */
export interface MemberAnswerView {
  memberId: string;
  name: string;
  isPrimary: boolean;
  status: (typeof rsvps.$inferSelect)["status"] | null;
}

/** Who is reading, when the reader holds a member's own credential. */
export interface ViewerIdentity {
  memberId: string;
  name: string;
  /** True when this reader may answer for everybody, not only themselves. */
  isPrimary: boolean;
}

export interface PublicInvitationView {
  tokenKind: PublicTokenKind;
  event: PublicEventView;
  /** The household this link belongs to, when it belongs to one. */
  householdName: string | null;
  /**
   * Which shape this reader answers in: `PER_MEMBER` for a listed household,
   * whose people are known, and `PARTY_SIZE` for a guest nobody listed, who
   * says how many they bring. Stated rather than inferred from whether
   * `members` is empty — the page renders two different forms from it.
   */
  answerShape: (typeof ANSWER_SHAPES)[number];
  /**
   * The household's people and their answers. Empty for a general-link
   * arrival, which has no household yet.
   */
  members: MemberAnswerView[];
  /**
   * The household's member names, for pre-filling the attendee rows an
   * unlisted guest types. Kept separate from `members` because it is a
   * convenience for one form and not an identity for anything.
   */
  householdMembers: string[];
  /** Who this link belongs to, or null for a view link or a general link. */
  viewer: ViewerIdentity | null;
  /** The answer already on file, so a returning guest sees it rather than a blank form. */
  currentResponse: {
    status: (typeof rsvps.$inferSelect)["status"];
    partySize: number | null;
    message: string | null;
    attendeeNames: string[];
    updatedAt: Date;
  } | null;
}

/** The event as a guest may read it: no host, no guest list, no ids. */
export function publicEventView(event: EventRow): PublicEventView {
  return {
    title: event.title,
    description: event.description,
    location: event.location,
    startsAt: event.startsAt,
    endsAt: event.endsAt,
    timezone: event.timezone,
    rsvpDeadline: event.rsvpDeadline,
    maxPartySize: event.maxPartySize,
    status: event.status,
    flyerUrl: event.flyerUrl,
    themeColor: event.themeColor,
  };
}

/**
 * What the invitation page renders.
 *
 * Deliberately narrow: the host's identity, the guest list, other households'
 * answers and every token but the one the caller already holds stay out of it.
 * A public page is read by whoever has the link, including whoever it was
 * forwarded to.
 */
export async function publicInvitation(
  token: string,
): Promise<PublicInvitationView | null> {
  const resolved = await resolvePublicToken(token);
  if (!resolved) return null;

  if (resolved.kind === "GENERAL_LINK") {
    return {
      tokenKind: "GENERAL_LINK",
      event: publicEventView(resolved.event),
      householdName: null,
      // Nobody listed this guest, so they have nobody to answer for but
      // themselves, and no member rows to answer against.
      answerShape: "PARTY_SIZE",
      members: [],
      householdMembers: [],
      viewer: null,
      currentResponse: null,
    };
  }

  const [existing, members] = await Promise.all([
    householdAnswer(resolved.event.id, resolved.familyId),
    householdMemberAnswers(resolved.event.id, resolved.familyId),
  ]);

  return {
    tokenKind: "INVITATION",
    event: publicEventView(resolved.event),
    householdName: resolved.familyName,
    answerShape: answerShapeFor(members),
    members,
    householdMembers: members.map((m) => m.name),
    // A view link belongs to the household, not to a person: it names nobody,
    // and it is the one credential here that cannot answer at all.
    viewer: null,
    currentResponse: existing,
  };
}

/**
 * Which shape a household answers in.
 *
 * A household with members answers **per person** — that is what having
 * members means, and it is the same condition the write path decides on, since
 * a member credential only exists for a member. A household with none has
 * nobody to attend and therefore a number: the ad-hoc case, and also a listed
 * household nobody has been added to yet, which has nobody who can answer at
 * all.
 */
export function answerShapeFor(
  members: unknown[],
): (typeof ANSWER_SHAPES)[number] {
  return members.length > 0 ? "PER_MEMBER" : "PARTY_SIZE";
}

/** The household's envelope and the free-text names on it, or null. */
export async function householdAnswer(
  eventId: string,
  familyId: string,
): Promise<PublicInvitationView["currentResponse"]> {
  const db = getDb();

  const [existing] = await db
    .select()
    .from(rsvps)
    .where(and(eq(rsvps.eventId, eventId), eq(rsvps.familyId, familyId)))
    .limit(1);
  if (!existing) return null;

  const rows = await db
    .select({ name: rsvpAttendees.name })
    .from(rsvpAttendees)
    .where(eq(rsvpAttendees.rsvpId, existing.id))
    .orderBy(asc(rsvpAttendees.position), asc(rsvpAttendees.id));

  return {
    status: existing.status,
    // Only ever the number an unlisted guest typed. A listed household's row
    // holds NULL here, and a reader that showed it would be showing nothing.
    partySize: existing.answerShape === "PARTY_SIZE" ? existing.partySize : null,
    message: existing.message,
    attendeeNames: existing.answerShape === "PARTY_SIZE" ? rows.map((r) => r.name) : [],
    updatedAt: existing.updatedAt,
  };
}

/**
 * The household's active members with each one's own answer, oldest first.
 *
 * A left join, because "has not answered" is an absent row rather than a
 * status, and the form has to show the people who have said nothing — they are
 * the ones it is asking about.
 */
export async function householdMemberAnswers(
  eventId: string,
  familyId: string,
): Promise<MemberAnswerView[]> {
  const rows = await getDb()
    .select({
      memberId: familyMembers.id,
      name: familyMembers.name,
      isPrimary: familyMembers.isPrimary,
      status: rsvpAttendance.status,
    })
    .from(familyMembers)
    .leftJoin(
      rsvpAttendance,
      and(
        eq(rsvpAttendance.familyMemberId, familyMembers.id),
        eq(rsvpAttendance.eventId, eventId),
      ),
    )
    .where(
      and(eq(familyMembers.familyId, familyId), eq(familyMembers.isActive, true)),
    )
    .orderBy(asc(familyMembers.createdAt), asc(familyMembers.id));

  return rows.map((row) => ({
    memberId: row.memberId,
    name: row.name,
    isPrimary: row.isPrimary,
    status: row.status as MemberAnswerView["status"],
  }));
}

export interface AdHocHousehold {
  invitation: InvitationRow;
  /**
   * The response credential for this household. An ad-hoc household has no
   * registered owner, so the person who submitted is its owner by construction
   * and this is theirs — the same rule as an invited household, with a
   * different subject.
   */
  responseToken: string;
}

/**
 * The household nobody vouched for.
 *
 * A general-link guest has no family, and leaving `family_id` NULL would
 * defeat UNIQUE(event_id, family_id) outright: Postgres treats NULLs as
 * distinct, so a nullable column would permit unlimited duplicate answers from
 * exactly the guests whose identity nobody has confirmed. Giving them a real
 * (ad-hoc) household row means one constraint covers everyone, with no special
 * case in the write path.
 *
 * Created only once the answer has already passed validation, so a refused
 * submission leaves no empty household behind.
 *
 * **It opens no transaction of its own; it runs in the caller's.** That is what
 * the `tx` parameter is for. When this committed its own transaction before the
 * upsert's transaction began, a failing upsert left the families + invitations
 * + rsvp_tokens rows committed with no RSVP against them — and because a guest
 * who sees an error retries, every retry added another phantom household to the
 * host's dashboard, inflating the invited count and depressing the response
 * rate with nobody new having arrived.
 *
 * Three rows across three tables that mean nothing without the answer they
 * exist for must commit with it or not at all, so the boundary belongs to
 * whoever writes the answer.
 */
export async function createAdHocHousehold(
  tx: Executor,
  eventId: string,
  householdName: string,
): Promise<AdHocHousehold> {
  const [family] = await tx
    .insert(families)
    .values({ ownerId: null, name: householdName, isAdHoc: true })
    .returning();

  // Ids are minted here so the tokens can be derived from them before the
  // rows exist — the same pattern `services/invitations` uses.
  const invitationId = randomUUID();
  const [invitation] = await tx
    .insert(invitations)
    .values({
      id: invitationId,
      eventId,
      familyId: family.id,
      tokenVersion: 1,
      tokenHash: hashToken(deriveToken("invitation", invitationId, 1)),
      source: "GENERAL_LINK",
    })
    .returning();

  const responseTokenId = randomUUID();
  const responseToken = deriveToken("rsvp", responseTokenId, 1);
  await tx.insert(rsvpTokens).values({
    id: responseTokenId,
    invitationId: invitation.id,
    tokenVersion: 1,
    tokenHash: hashToken(responseToken),
  });

  return { invitation, responseToken };
}
