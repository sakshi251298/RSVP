import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { users, type UserRole } from "@/db/schema";
import { can, type Action } from "@/auth/permissions";

/**
 * The role gate: fetch the caller's role and decide.
 *
 * Deliberately the same shape as `requireVerified` in
 * `services/email-verification`, because it is the same kind of thing and the
 * project should only have one. Read that module's note for the full argument;
 * the short version is that **the gate has to be unforgettable**. A check
 * written into a route handler is a check the third route to need it will not
 * have. A refusal in the *result type* of the operation is a check the
 * compiler insists on: a new caller that ignores it does not typecheck.
 *
 * So, as there: this takes a **user id, not a request**. It cannot be
 * satisfied by anything a caller sent — there is no header, cookie, body field
 * or query parameter anywhere in this application that can influence what role
 * the gate sees — and it is callable from a service with no `Request` in
 * scope, which is the whole reason it lives here rather than in a handler or a
 * middleware.
 *
 * ## Two gates, both checked
 *
 * This is the second gate on the host operations, not a replacement for the
 * first. `createEvent` and `inviteFamily` already refuse an account that has
 * not proved its email address. Verification and role are independent
 * questions — "are you who you said you are?" and "what may you do?" — and
 * each refusal has its own reason in its own result type, so neither can be
 * mistaken for the other and neither standing in for the other.
 *
 * ## And ownership is not here at all
 *
 * Nothing in this module reads `families.owner_id` or `events.host_id`, and
 * nothing that reads those consults this. That separation is the point of the
 * ticket: ownership decides *whose row this is*, a role decides *what kind of
 * operation you may run*, and the two are combined with AND by virtue of being
 * checked in different places that neither knows about the other. An ADMIN
 * passing this gate has learned nothing about anybody's household — see the
 * long note in `auth/permissions`.
 */

/**
 * Why an operation was refused on the caller's role, in the same shape as
 * `VerificationGate`.
 *
 * Success carries the role, because the caller that just asked "may they?"
 * frequently also wants to know "as what?" for its own response, and a second
 * query for a column we have just read would be silly.
 */
export type PermissionGate =
  | { ok: true; role: UserRole }
  | { ok: false; reason: "FORBIDDEN" };

const REFUSED: PermissionGate = { ok: false, reason: "FORBIDDEN" };

/**
 * May this account take this action?
 *
 * One query for the role, one pure lookup in the matrix. The role is read
 * **now**, on this request, which is what makes a promotion or a demotion take
 * effect on the next request with nothing to invalidate: there is no cached
 * copy of a role anywhere in this application, not on the session row, not in
 * the cookie, not in a module-level map.
 *
 * A missing row is refused rather than allowed. The caller is supposed to be
 * authenticated, so it should not happen; if it somehow does, "no" is the
 * answer that cannot be exploited.
 */
export async function requirePermission(
  userId: string,
  action: Action,
): Promise<PermissionGate> {
  const role = await roleOf(userId);
  if (!role || !can(role, action)) return REFUSED;
  return { ok: true, role };
}

/**
 * The role on an account, or null if there is no such account.
 *
 * For a caller that needs the role itself — a page deciding what navigation to
 * draw. It is **not** an authorization check and must not be used as one: the
 * difference between this and `requirePermission` is the difference between
 * reading policy and applying it, and a handler that fetched the role and
 * compared it to a literal would be the per-route decision this ticket exists
 * to remove.
 */
export async function roleOf(userId: string): Promise<UserRole | null> {
  const [row] = await getDb()
    .select({ role: users.role })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  return row?.role ?? null;
}
