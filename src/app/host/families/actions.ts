"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { currentUserFromCookieStore } from "@/auth/session-cookie";
import { isUuid } from "@/lib/http";
import {
  addMember,
  createFamily,
  deleteFamily,
  removeMember,
  renameFamily,
  updateMember,
  type MemberInput,
} from "@/services/families";

/**
 * Everything these screens write.
 *
 * Server actions rather than `fetch` to the JSON API, for one reason that
 * matters and one that follows from it:
 *
 *   - The API's write endpoints take the bearer token and deliberately refuse
 *     the session cookie, so that nothing state-changing can be driven by a
 *     cookie a browser attached on somebody else's say-so. A server-rendered
 *     page has no way to present a bearer token without putting a live
 *     credential into the markup, which is the mistake the cookie exists to
 *     undo. An action runs on the server, reads the `HttpOnly` cookie there,
 *     and the credential never reaches the page at all.
 *   - A `<form action={...}>` with no `onSubmit` works with JavaScript turned
 *     off or still loading. Adding a child to a household must not depend on a
 *     bundle having arrived.
 *
 * Cross-site POSTs are covered twice over: the cookie is `SameSite=Lax`, which
 * withholds it from them, and Next checks the `Origin` of every action call.
 *
 * Every action re-reads the caller from the cookie and passes that id to the
 * service, which scopes its own query by owner. No action trusts a family id
 * from the form as proof of anything.
 */

/** Who is calling; a signed-out caller is sent to sign in and writes nothing. */
async function callerOr(next: string): Promise<{ id: string }> {
  const user = await currentUserFromCookieStore();
  if (!user) redirect(`/signin?next=${encodeURIComponent(next)}`);
  return user;
}

const FAMILIES = "/host/families";
const familyPath = (id: string) => `${FAMILIES}/${id}`;

const name = z.string().trim().min(1).max(200);

/**
 * An optional text field as a browser sends it: absent, or present and empty
 * because the host left the box blank.
 *
 * Blank means "no value", not "the empty string" — a member with no email has
 * `null`, which is what makes them a member without an email rather than a
 * member with a nonsense one. This is the detail the whole product turns on:
 * a child or a grandparent without an address still counts toward the
 * household, so the field has to be genuinely optional all the way down.
 */
function optional(value: FormDataEntryValue | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

const emailField = z.string().trim().email().max(320);
const phoneField = z.string().trim().min(1).max(50);
const relationshipField = z.string().trim().min(1).max(100);

/** The member fields, or the name of the first field that is not usable. */
function readMember(
  data: FormData,
): { ok: true; value: MemberInput } | { ok: false; field: string } {
  const parsedName = name.safeParse(data.get("name"));
  if (!parsedName.success) return { ok: false, field: "name" };

  const email = optional(data.get("email"));
  if (email !== null && !emailField.safeParse(email).success) {
    return { ok: false, field: "email" };
  }

  const phone = optional(data.get("phone"));
  if (phone !== null && !phoneField.safeParse(phone).success) {
    return { ok: false, field: "phone" };
  }

  const relationship = optional(data.get("relationship"));
  if (
    relationship !== null &&
    !relationshipField.safeParse(relationship).success
  ) {
    return { ok: false, field: "relationship" };
  }

  return { ok: true, value: { name: parsedName.data, email, phone, relationship } };
}

/** A family id out of a form, checked before it reaches a `uuid` column. */
function familyId(data: FormData): string {
  const value = data.get("familyId");
  if (typeof value !== "string" || !isUuid(value)) redirect(FAMILIES);
  return value;
}

export async function createFamilyAction(data: FormData): Promise<void> {
  const user = await callerOr(FAMILIES);

  const parsed = name.safeParse(data.get("name"));
  if (!parsed.success) redirect(`${FAMILIES}?error=name`);

  const created = await createFamily(user.id, parsed.data);
  // Nothing the host typed is at fault, so the form is not blamed: the role
  // does not permit running households. No role in this app refuses that
  // today, so this branch is unreachable rather than neglected — it exists
  // because the result type says it can, and the page has a notice for it.
  if (!created.ok) redirect(`${FAMILIES}?error=forbidden`);

  redirect(familyPath(created.value.id));
}

export async function renameFamilyAction(data: FormData): Promise<void> {
  const id = familyId(data);
  const user = await callerOr(familyPath(id));

  const parsed = name.safeParse(data.get("name"));
  if (!parsed.success) redirect(`${familyPath(id)}?error=name`);

  const result = await renameFamily(id, user.id, parsed.data);
  // A household that is not the caller's is reported as missing, exactly as
  // the API reports it: that somebody else's household exists is private.
  if (!result.ok) redirect(`${FAMILIES}?error=missing`);

  redirect(`${familyPath(id)}?saved=name`);
}

export async function deleteFamilyAction(data: FormData): Promise<void> {
  const id = familyId(data);
  const user = await callerOr(familyPath(id));

  const result = await deleteFamily(id, user.id);
  if (!result.ok) redirect(`${FAMILIES}?error=missing`);

  redirect(`${FAMILIES}?deleted=1`);
}

export async function addMemberAction(data: FormData): Promise<void> {
  const id = familyId(data);
  const user = await callerOr(familyPath(id));

  const fields = readMember(data);
  if (!fields.ok) redirect(`${familyPath(id)}?error=${fields.field}`);

  const result = await addMember(id, user.id, fields.value);
  if (!result.ok) redirect(`${FAMILIES}?error=missing`);

  redirect(`${familyPath(id)}?added=${result.value.id}`);
}

export async function updateMemberAction(data: FormData): Promise<void> {
  const id = familyId(data);
  const user = await callerOr(familyPath(id));

  const memberId = data.get("memberId");
  if (typeof memberId !== "string" || !isUuid(memberId)) {
    redirect(familyPath(id));
  }

  const fields = readMember(data);
  if (!fields.ok) {
    redirect(`${familyPath(id)}?error=${fields.field}&editing=${memberId}`);
  }

  // The patch names every field the form showed, including the ones left
  // blank: clearing an email is a real edit, and an absent key would leave the
  // old address in place while the host believes they removed it.
  const result = await updateMember(id, memberId, user.id, fields.value);
  if (!result.ok) redirect(`${familyPath(id)}?error=missing`);

  redirect(`${familyPath(id)}?saved=${memberId}`);
}

/**
 * Remove a member — or retire them, if an RSVP already names them.
 *
 * Which of the two happened is carried back to the page, because they are
 * genuinely different outcomes and a host who presses "Remove" and still sees
 * the name in the list will otherwise conclude the app is broken. Only the
 * member's id travels in the URL, never their name: a relative's name has no
 * business in browser history or an access log.
 */
export async function removeMemberAction(data: FormData): Promise<void> {
  const id = familyId(data);
  const user = await callerOr(familyPath(id));

  const memberId = data.get("memberId");
  if (typeof memberId !== "string" || !isUuid(memberId)) {
    redirect(familyPath(id));
  }

  const result = await removeMember(id, memberId, user.id);
  if (!result.ok) redirect(`${familyPath(id)}?error=missing`);

  redirect(
    result.outcome === "DEACTIVATED"
      ? `${familyPath(id)}?retired=${memberId}`
      : `${familyPath(id)}?removed=1`,
  );
}
