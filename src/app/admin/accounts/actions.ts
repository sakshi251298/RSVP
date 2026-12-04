"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { currentUserFromCookieStore } from "@/auth/session-cookie";
import { isUuid } from "@/lib/http";
import { USER_ROLES } from "@/db/schema";
import { assignRole } from "@/services/accounts";

/**
 * The one thing this screen writes.
 *
 * A server action rather than `fetch` to the JSON API, for the two reasons the
 * household screens give (see `src/app/host/families/actions.ts`): the API's
 * write endpoints take a bearer token and deliberately refuse the session
 * cookie, and a `<form action={...}>` with no `onSubmit` submits with
 * JavaScript turned off or still arriving. Changing somebody's role must not
 * depend on a bundle having landed.
 *
 * The action re-reads the caller from the `HttpOnly` cookie and hands that id
 * to `assignRole`, which runs the role gate itself. **It does not check the
 * role here.** The page hides the form from a caller who may not use it, and
 * that hiding is cosmetic: this action is a POST endpoint like any other, and
 * if the only thing standing between a USER and a promotion were a form that
 * was not drawn, there would be nothing standing there at all.
 */

const ACCOUNTS = "/admin/accounts";

const schema = z.object({
  userId: z.string().refine(isUuid),
  role: z.enum(USER_ROLES),
});

export async function assignRoleAction(data: FormData): Promise<void> {
  const caller = await currentUserFromCookieStore();
  if (!caller) redirect(`/signin?next=${encodeURIComponent(ACCOUNTS)}`);

  const parsed = schema.safeParse({
    userId: data.get("userId"),
    role: data.get("role"),
  });
  if (!parsed.success) redirect(`${ACCOUNTS}?error=invalid`);

  const result = await assignRole(caller.id, parsed.data.userId, parsed.data.role);

  if (!result.ok) {
    // Each refusal says a different thing and the administrator can act on
    // all three, so they are not collapsed into one message.
    redirect(`${ACCOUNTS}?error=${result.reason.toLowerCase()}`);
  }

  redirect(`${ACCOUNTS}?changed=${encodeURIComponent(result.value.email)}`);
}
