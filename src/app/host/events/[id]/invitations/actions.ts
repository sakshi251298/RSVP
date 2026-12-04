"use server";

import { redirect } from "next/navigation";
import { currentUserFromCookieStore } from "@/auth/session-cookie";
import { isUuid } from "@/lib/http";
import { inviteFamily, revokeInvitation } from "@/services/invitations";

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
