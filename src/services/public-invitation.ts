import { randomUUID } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import { getDb, type Executor } from "@/db/client";
import {
  events,
  families,
  familyMembers,
  invitations,
  rsvpAttendees,
  rsvps,
  rsvpTokens,
} from "@/db/schema";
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

export interface PublicInvitationView {
  tokenKind: PublicTokenKind;
  event: PublicEventView;
  /** The household this link belongs to, when it belongs to one. */
  householdName: string | null;
  /**
   * The household's members, so the form can pre-fill the names the guest
   * would otherwise retype. Empty for a general-link arrival, which has no
   * household yet.
   */
  householdMembers: string[];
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
      householdMembers: [],
      currentResponse: null,
    };
  }

  const db = getDb();

  const members = await db
    .select({ name: familyMembers.name })
    .from(familyMembers)
    .where(
      and(
        eq(familyMembers.familyId, resolved.familyId),
        eq(familyMembers.isActive, true),
      ),
    )
    .orderBy(asc(familyMembers.createdAt), asc(familyMembers.id));

  const [existing] = await db
    .select()
    .from(rsvps)
    .where(
      and(
        eq(rsvps.eventId, resolved.event.id),
        eq(rsvps.familyId, resolved.familyId),
      ),
    )
    .limit(1);

  let attendeeNames: string[] = [];
  if (existing) {
    const rows = await db
      .select({ name: rsvpAttendees.name })
      .from(rsvpAttendees)
      .where(eq(rsvpAttendees.rsvpId, existing.id))
      .orderBy(asc(rsvpAttendees.position), asc(rsvpAttendees.id));
    attendeeNames = rows.map((r) => r.name);
  }

  return {
    tokenKind: "INVITATION",
    event: publicEventView(resolved.event),
    householdName: resolved.familyName,
    householdMembers: members.map((m) => m.name),
    currentResponse: existing
      ? {
          status: existing.status,
          partySize: existing.partySize,
          message: existing.message,
          attendeeNames,
          updatedAt: existing.updatedAt,
        }
      : null,
  };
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
