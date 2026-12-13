import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { families, familyMembers, invitations } from "@/db/schema";
import { deriveToken, hashToken } from "@/lib/tokens";
import { hostedEvent } from "@/services/events";
import { requireVerified } from "@/services/email-verification";
import { fanOutInvitation } from "@/services/invitation-fanout";
import type { FanOutReport } from "@/services/invitation-fanout";
import {
  issueMemberCredentials,
  memberCredentials,
  type MemberCredential,
} from "@/services/member-credentials";

/**
 * Household invitations: the join between an event and a household, plus the
 * links that make it usable.
 *
 * Same discipline as `services/families` and `services/events` — every function
 * takes the calling host's id and scopes its own query. Reaching an invitation
 * here always goes through the event, and the event always goes through
 * `hostedEvent(eventId, hostId)`, so there is no path in this module that
 * returns an invitation belonging to an event the caller does not host. A route
 * that forgot an ownership check would still not be able to read one.
 *
 * Two link kinds exist on purpose, and this module owns one of them:
 *
 *   - the **per-household invitation link** created here, for a private
 *     gathering where the host knows who is coming; and
 *   - the **general event link** issued with the event in `services/events`,
 *     for a community event where pre-listing every household is impossible.
 *
 * KAN-5 builds the public side of both. This module stops at creating the
 * records and handing the host the links.
 */

export type InvitationRow = typeof invitations.$inferSelect;

/** A member the fan-out can reach, and one it cannot. */
export interface MemberDelivery {
  id: string;
  name: string;
  email: string | null;
}

/**
 * Who in the household will actually hear about the event.
 *
 * This is the reporting half of the spec's rule that members without an email
 * are *skipped and reported*, never silently dropped — the host sees the gap
 * and can go and ask for an address. KAN-8 sends the mail; the split is
 * computed here so the host can see it before a single message goes out.
 */
export interface DeliveryReport {
  withEmail: MemberDelivery[];
  withoutEmail: MemberDelivery[];
}

export interface InvitationView {
  id: string;
  eventId: string;
  familyId: string;
  familyName: string;
  source: InvitationRow["source"];
  /** The household's view link. Every member of the household holds this. */
  invitationToken: string | null;
  /**
   * One response link per member, named — the credentials that can actually
   * answer. The host sees them so they can re-send one person's without
   * re-sending the household's, and holds none of their own: there is no
   * `responseToken` on this view any more, because there is no such thing as
   * the household's answer to hold a credential for.
   */
  memberLinks: MemberCredential[];
  lastSentAt: Date | null;
  revokedAt: Date | null;
  createdAt: Date;
  members: DeliveryReport;
}

/**
 * What the host gets back from an invite: the invitation, plus the truth about
 * who was actually reached. `delivery` is the fan-out's report — who was
 * emailed, with which link, and who was skipped for want of an address.
 */
export type InvitedView = InvitationView & { delivery: FanOutReport };

export type InviteResult =
  | { ok: true; created: boolean; value: InvitedView }
  | { ok: false; reason: "NOT_FOUND" }
  | { ok: false; reason: "FAMILY_NOT_FOUND" }
  | { ok: false; reason: "EVENT_CANCELLED" }
  | { ok: false; reason: "EMAIL_UNVERIFIED" };

export type Found<T> = { ok: true; value: T } | { ok: false; reason: "NOT_FOUND" };

async function deliveryReport(familyId: string): Promise<DeliveryReport> {
  const members = await getDb()
    .select({
      id: familyMembers.id,
      name: familyMembers.name,
      email: familyMembers.email,
    })
    .from(familyMembers)
    .where(
      and(eq(familyMembers.familyId, familyId), eq(familyMembers.isActive, true)),
    )
    .orderBy(asc(familyMembers.createdAt), asc(familyMembers.id));

  return {
    withEmail: members.filter((m) => m.email !== null && m.email !== ""),
    withoutEmail: members.filter((m) => m.email === null || m.email === ""),
  };
}

async function toInvitationView(
  invitation: InvitationRow,
  familyName: string,
): Promise<InvitationView> {
  return {
    id: invitation.id,
    eventId: invitation.eventId,
    familyId: invitation.familyId,
    familyName,
    source: invitation.source,
    invitationToken: deriveToken(
      "invitation",
      invitation.id,
      invitation.tokenVersion,
    ),
    memberLinks: await memberCredentials(invitation.id),
    lastSentAt: invitation.lastSentAt,
    revokedAt: invitation.revokedAt,
    createdAt: invitation.createdAt,
    members: await deliveryReport(invitation.familyId),
  };
}

/**
 * Invite one of the host's own households.
 *
 * Idempotent per household, and that is the point rather than a convenience:
 * `UNIQUE(event_id, family_id)` makes the household the unit of invitation, so
 * a second call is a *re-send*, not a second guest-list entry. It therefore
 * keeps the existing token — a link already sitting in somebody's inbox must
 * not stop working because the host clicked the button again — and only moves
 * `last_sent_at`.
 *
 * It is one `insert ... on conflict do update`, so two hosts (or two clicks)
 * racing cannot produce two invitations for one household. No read-then-write.
 *
 * **The verification gate is checked first, before the event is even looked
 * up.** This is the operation the gate exists for: an invite is this app
 * sending mail to people the host named, and an account that has not proved its
 * own address must not be able to do that. First, so that an unverified caller
 * cannot use the difference between the gate's refusal and a 404 to find out
 * which event ids exist. See `services/email-verification`.
 */
export async function inviteFamily(
  eventId: string,
  hostId: string,
  familyId: string,
  now: Date = new Date(),
): Promise<InviteResult> {
  const verified = await requireVerified(hostId);
  if (!verified.ok) return verified;

  const event = await hostedEvent(eventId, hostId);
  if (!event) return { ok: false, reason: "NOT_FOUND" };

  // A cancelled event takes no new guests: nobody should be invited to
  // something that is not happening.
  if (event.status === "CANCELLED") {
    return { ok: false, reason: "EVENT_CANCELLED" };
  }

  // The host may only invite households they own. Taking the id on trust would
  // let one host attach another host's household — and its members' contact
  // details — to their own event.
  const [family] = await getDb()
    .select({ id: families.id, name: families.name })
    .from(families)
    .where(and(eq(families.id, familyId), eq(families.ownerId, hostId)))
    .limit(1);
  if (!family) return { ok: false, reason: "FAMILY_NOT_FOUND" };

  // Mint the id here so the token can be derived from it before the row exists.
  // On conflict this id is discarded and the existing row comes back, which is
  // exactly what distinguishes a first invite from a re-send below.
  const id = randomUUID();
  const token = deriveToken("invitation", id, 1);

  const [invitation] = await getDb()
    .insert(invitations)
    .values({
      id,
      eventId,
      familyId,
      tokenVersion: 1,
      tokenHash: hashToken(token),
      source: "HOST",
      lastSentAt: now,
    })
    .onConflictDoUpdate({
      target: [invitations.eventId, invitations.familyId],
      set: {
        // Re-inviting a household the host had revoked reinstates it: an
        // explicit invite is a clear instruction, and the alternative is a
        // household that can never be invited again.
        revokedAt: null,
        lastSentAt: now,
        updatedAt: sql`now()`,
      },
    })
    .returning();

  // `created` distinguishes a first invitation from a re-send so the route can
  // answer 201 or 200. The returned row's id tells us which happened: on
  // conflict it is the household's existing invitation, not the one we minted.
  const created = invitation.id === id;

  /**
   * Every active member gets a credential — on the first invite and on every
   * re-send, because the household may have gained somebody since. It is
   * idempotent, so a link already in an inbox is untouched; see
   * `services/member-credentials`.
   *
   * It is not conditional on `created` any more. It was, when there was one
   * credential per household, and a household that gained a member after the
   * first invite would have left that person with nothing that could answer.
   */
  await issueMemberCredentials(invitation.id, family.id);

  const view = await toInvitationView(invitation, family.name);

  // The mail goes out *after* the invitation and every member's credential
  // exist, and from the derived tokens the host is about to be shown — so what
  // lands in an inbox is the same link the dashboard offers, not a second
  // generation of it. A re-send sends again on purpose: that is what the host
  // asked for.
  const delivery = await fanOutInvitation({
    eventId: event.id,
    eventTitle: event.title,
    hostId,
    familyId: family.id,
    familyName: family.name,
    invitationToken: view.invitationToken ?? deriveToken(
      "invitation",
      invitation.id,
      invitation.tokenVersion,
    ),
    memberLinks: view.memberLinks,
  });

  return { ok: true, created, value: { ...view, delivery } };
}

/** The host's guest list for one of their own events. */
export async function listInvitations(
  eventId: string,
  hostId: string,
): Promise<Found<InvitationView[]>> {
  const event = await hostedEvent(eventId, hostId);
  if (!event) return { ok: false, reason: "NOT_FOUND" };

  const rows = await getDb()
    .select({ invitation: invitations, familyName: families.name })
    .from(invitations)
    .innerJoin(families, eq(families.id, invitations.familyId))
    .where(eq(invitations.eventId, eventId))
    .orderBy(asc(invitations.createdAt), asc(invitations.id));

  const views: InvitationView[] = [];
  for (const row of rows) {
    views.push(await toInvitationView(row.invitation, row.familyName));
  }
  return { ok: true, value: views };
}

/**
 * Withdraw an invitation.
 *
 * Revocation is a property of the invitation, not of each link it issued: both
 * resolvers — `resolvePublicToken` for the household's view link and
 * `resolveResponseToken` for every member's response credential — already
 * refuse a row whose `revoked_at` is set, and the response tokens' lookup joins
 * through the invitation precisely so that one write closes every door, however
 * many members the household has. Nothing is deleted: the host keeps the record
 * that this household was invited and withdrawn, and `inviteFamily` can
 * reinstate it.
 *
 * Idempotent, and deliberately so. A second DELETE is the host clicking twice,
 * not an error, and it must not move the timestamp — the moment the link died
 * is a fact about the first call. A 404 here would also be a poor answer: the
 * invitation is still there, still revoked.
 */
export async function revokeInvitation(
  eventId: string,
  hostId: string,
  invitationId: string,
  now: Date = new Date(),
): Promise<Found<InvitationView>> {
  // Through the event, as every read in this module is: an invitation id on
  // its own is not enough to reach an invitation.
  const event = await hostedEvent(eventId, hostId);
  if (!event) return { ok: false, reason: "NOT_FOUND" };

  const [updated] = await getDb()
    .update(invitations)
    .set({ revokedAt: sql`coalesce(${invitations.revokedAt}, ${now})`, updatedAt: sql`now()` })
    .where(
      and(eq(invitations.id, invitationId), eq(invitations.eventId, eventId)),
    )
    .returning();

  if (!updated) return { ok: false, reason: "NOT_FOUND" };

  const [family] = await getDb()
    .select({ name: families.name })
    .from(families)
    .where(eq(families.id, updated.familyId))
    .limit(1);

  return { ok: true, value: await toInvitationView(updated, family?.name ?? "") };
}
