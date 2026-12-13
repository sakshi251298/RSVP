"use server";

import { randomUUID } from "node:crypto";
import { redirect } from "next/navigation";
import { currentUserFromCookieStore } from "@/auth/session-cookie";
import { isUuid } from "@/lib/http";
import { inviteFamily, revokeInvitation } from "@/services/invitations";
import { inviteByEmail } from "@/services/invite-by-email";
import {
  REPORT_COOKIE,
  REPORT_MAX_AGE_SECONDS,
  encodeReport,
  isEmptyReport,
  reportFrom,
} from "./report";

/**
 * Everything the invitation screen writes.
 *
 * Server actions rather than `fetch` to the JSON API, for the same two reasons
 * as `app/host/families/actions`: the API's write endpoints take a bearer token
 * and refuse the session cookie, and a `<form action={...}>` with no `onSubmit`
 * submits with JavaScript off or still loading. Inviting a household must not
 * depend on a bundle having arrived.
 *
 * Every action re-reads the caller from the cookie and passes that id to the
 * service, which scopes its own query by host. No action trusts an id from the
 * form as proof of anything.
 */

const invitationsPath = (eventId: string) =>
  `/host/events/${eventId}/invitations`;

/** Who is calling; a signed-out caller is sent to sign in and writes nothing. */
async function callerOr(next: string): Promise<{ id: string }> {
  const user = await currentUserFromCookieStore();
  if (!user) redirect(`/signin?next=${encodeURIComponent(next)}`);
  return user;
}

/** An event id out of a form, checked before it reaches a `uuid` column. */
function eventId(data: FormData): string {
  const value = data.get("eventId");
  if (typeof value !== "string" || !isUuid(value)) redirect("/host/events");
  return value;
}

/**
 * Invite, or re-invite, one or several households.
 *
 * One action for both because the service makes no distinction: `inviteFamily`
 * is idempotent per household by way of `UNIQUE(event_id, family_id)`, so a
 * second call is a re-send that keeps the household's existing links rather
 * than a second guest-list entry. The "Re-send" button on a household is
 * therefore this same action with one id.
 *
 * A refusal stops the batch and is reported by its reason. `EVENT_CANCELLED`
 * especially: a host told only that something failed will press the button
 * again, and the only thing that would fix it is republishing the event.
 */
export async function inviteFamiliesAction(data: FormData): Promise<void> {
  const id = eventId(data);
  const path = invitationsPath(id);
  const user = await callerOr(path);

  const familyIds = data
    .getAll("familyId")
    .filter((value): value is string => typeof value === "string" && isUuid(value));

  if (familyIds.length === 0) redirect(`${path}?error=none-chosen`);

  for (const familyId of familyIds) {
    const result = await inviteFamily(id, user.id, familyId);
    if (result.ok) continue;

    switch (result.reason) {
      case "EVENT_CANCELLED":
        redirect(`${path}?error=cancelled`);
      case "EMAIL_UNVERIFIED":
        redirect(`${path}?error=unverified`);
      case "FAMILY_NOT_FOUND":
        redirect(`${path}?error=missing`);
      // An event that is not the caller's is reported as missing, exactly as
      // the API reports it: that somebody else's event exists is private.
      case "NOT_FOUND":
        redirect("/host/events?error=missing");
    }
  }

  // Only how many, never who: a relative's name has no business in browser
  // history, a referrer or an access log. The names are on the page itself,
  // which is where the delivery report belongs anyway.
  redirect(`${path}?sent=${familyIds.length}`);
}

/**
 * Invite one or more email addresses, each of which becomes a household.
 *
 * The decision is all in `services/invite-by-email` — parse, match or create,
 * invite. This action is the two things an action is for: who is calling, and
 * where they end up.
 *
 * It ends up somewhere different from `inviteFamiliesAction` because it has
 * something different to say. A tick-box invite reports a count, and the
 * households are already named on the page. A quick-add has to report, per
 * address, that a new household was made, or that the address was already in
 * one of the host's households and *that* one was invited instead, or that it
 * is not an address at all — and none of that can go in the URL, because it is
 * made of other people's email addresses. So the report goes in a short-lived
 * `HttpOnly` cookie and the URL carries only the nonce that unlocks it. See
 * `./report`.
 */
export async function inviteByEmailAction(data: FormData): Promise<void> {
  const id = eventId(data);
  const path = invitationsPath(id);
  const user = await callerOr(path);

  const addresses = data.get("addresses");
  const typed = typeof addresses === "string" ? addresses : "";

  const result = await inviteByEmail(id, user.id, typed);

  if (!result.ok) {
    switch (result.reason) {
      case "NONE_GIVEN":
        redirect(`${path}?error=no-addresses`);
      case "TOO_MANY":
        redirect(`${path}?error=too-many`);
      case "EVENT_CANCELLED":
        redirect(`${path}?error=cancelled`);
      case "EMAIL_UNVERIFIED":
        redirect(`${path}?error=unverified`);
      case "FORBIDDEN":
        redirect(`${path}?error=forbidden`);
      case "FAMILY_NOT_FOUND":
        redirect(`${path}?error=missing`);
      // An event that is not the caller's is reported as missing, exactly as
      // the API reports it: that somebody else's event exists is private.
      case "NOT_FOUND":
        redirect("/host/events?error=missing");
    }
  }

  const nonce = randomUUID();
  const report = reportFrom(id, result.results, nonce);

  /*
    Nothing worth reporting. Unreachable as the code stands — a `REPEATED`
    entry only exists because an earlier copy of the same address produced one
    of the outcomes the report does carry, and a submission of nothing at all
    was refused as `NONE_GIVEN` above. It is handled because the result type
    says the list can be empty, and an empty panel that takes focus and says
    only "Those addresses" would be worse than the ordinary notice.
  */
  if (isEmptyReport(report)) redirect(`${path}?sent=0`);

  const { cookies } = await import("next/headers");
  const store = await cookies();
  store.set(REPORT_COOKIE, encodeReport(report), {
    // `/host`, not `/`: a public invitation page has no business being sent
    // this, and the cookie travels on every request under its path.
    path: "/host",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: REPORT_MAX_AGE_SECONDS,
  });

  redirect(`${path}?report=${nonce}`);
}

/**
 * Withdraw an invitation.
 *
 * Destructive from the guest's side — the links in their inbox stop working —
 * so the page asks first, on its own second state rather than in a dialog, and
 * this action only runs once the host has answered that question. Nothing is
 * deleted: the household stays on the guest list, marked as revoked, and can
 * be invited again.
 */
export async function revokeInvitationAction(data: FormData): Promise<void> {
  const id = eventId(data);
  const path = invitationsPath(id);
  const user = await callerOr(path);

  const invitationId = data.get("invitationId");
  if (typeof invitationId !== "string" || !isUuid(invitationId)) redirect(path);

  const result = await revokeInvitation(id, user.id, invitationId);
  if (!result.ok) redirect(`${path}?error=missing`);

  redirect(`${path}?revoked=1`);
}
