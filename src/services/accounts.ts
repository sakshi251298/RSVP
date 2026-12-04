import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { users, type UserRole } from "@/db/schema";
import { requirePermission } from "@/services/authorization";

/**
 * Account administration: who exists, and what role they hold.
 *
 * Every function here takes the **calling** user's id as its first argument
 * and runs the role gate itself, exactly as `services/families` takes the
 * caller's id and scopes its own query by owner. The refusal is in the result
 * type, so a route — or a server action, or a script, or a future admin
 * console — cannot reach these operations without handling the case where the
 * caller is not allowed to. That is the KAN-16 shape and it is here for the
 * same reason: a gate in the handler is a gate the next handler forgets.
 *
 * ## What this module can see, and what it deliberately cannot
 *
 * `users`, and only `users`. There is no join to `families`, `family_members`,
 * `events`, `invitations` or `rsvps` anywhere in this file, and that is a
 * constraint on the module rather than a description of today's queries: an
 * administrator reading the account directory must not thereby learn who is in
 * anybody's family. Household data belongs to the household's owner, and no
 * role in this application grants access to it — see the note in
 * `auth/permissions`.
 *
 * A guest who was invited to an event but never signed up has no `users` row
 * and so does not appear here at all. That is the right answer, not a gap: a
 * guest's name and address were entered by a household, and they are that
 * household's to hold.
 */

/**
 * An account as an administrator sees it.
 *
 * An explicit projection, never `users.$inferSelect`, and the difference is
 * load-bearing: `users` carries `password_hash`, `verification_token_hash` and
 * the verification expiry, and a `select()` with no column list would put all
 * three on the wire the moment somebody returned a row from here. The
 * requirements say exports never include passwords or tokens; this is where
 * that holds for reads.
 *
 * `emailVerified` is a boolean rather than the timestamp. An administrator
 * needs to know whether the address is confirmed; the minute at which it
 * happened is not theirs to have.
 */
export interface AccountView {
  id: string;
  email: string;
  displayName: string | null;
  role: UserRole;
  emailVerified: boolean;
  createdAt: Date;
}

export type ListAccountsResult =
  | { ok: true; value: AccountView[] }
  | { ok: false; reason: "FORBIDDEN" };

/**
 * Every account, oldest first.
 *
 * Unpaged, which is a decision with a horizon on it: this is an invitation app
 * for households, the directory is small, and a `LIMIT`/cursor with no screen
 * asking for one would be speculative. Search and filtering are named in the
 * requirements under Administration and are not in this ticket's acceptance
 * criteria; when they arrive, they arrive here, behind the same gate.
 */
export async function listAccounts(
  callerId: string,
): Promise<ListAccountsResult> {
  const gate = await requirePermission(callerId, "accounts:read");
  if (!gate.ok) return { ok: false, reason: "FORBIDDEN" };

  const rows = await getDb()
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
      emailVerifiedAt: users.emailVerifiedAt,
      createdAt: users.createdAt,
    })
    .from(users)
    .orderBy(asc(users.createdAt), asc(users.id));

  return {
    ok: true,
    value: rows.map((row) => ({
      id: row.id,
      email: row.email,
      displayName: row.displayName,
      role: row.role,
      emailVerified: row.emailVerifiedAt !== null,
      createdAt: row.createdAt,
    })),
  };
}

/**
 * Why a role change did not happen.
 *
 * The three reasons are distinguished because each one tells the administrator
 * something different and actionable, and none of them is an oracle: a caller
 * who gets this far has already been established as an ADMIN, so there is
 * nothing here they are not entitled to know.
 */
export type AssignRoleResult =
  | { ok: true; value: AccountView }
  | { ok: false; reason: "FORBIDDEN" | "NOT_FOUND" | "CANNOT_CHANGE_OWN_ROLE" };

/**
 * Promote or demote an account.
 *
 * The new role is a `UserRole`, so an unknown string cannot reach here — the
 * route parses it against `USER_ROLES` first and answers 422. By the time the
 * value is in this function it is one of the three.
 *
 * ## An administrator cannot change their own role
 *
 * Refused outright, before the target is even looked up. Two reasons, and the
 * second is the better one:
 *
 *   - **Nobody locks themselves out.** The last ADMIN demoting themselves
 *     leaves an installation with no account that can promote anyone, and the
 *     only repair is a hand-written `UPDATE` in production. Guarding against
 *     "the last one" specifically would mean counting admins and racing two
 *     concurrent demotions; refusing self-change is a rule with no race in it.
 *   - **A role change is always something one account did to another.** That
 *     makes the audit trail the requirements ask for actually mean something,
 *     and it removes the "I only changed my own" category of explanation. An
 *     administrator who genuinely wants to step down asks another
 *     administrator, which is the correct number of people to be involved in
 *     giving up a privilege.
 *
 * It is checked by comparing ids, not by comparing roles, so it holds just as
 * well for a MANAGER (who is refused earlier anyway) and for whatever roles
 * arrive later.
 */
export async function assignRole(
  callerId: string,
  targetUserId: string,
  role: UserRole,
): Promise<AssignRoleResult> {
  const gate = await requirePermission(callerId, "accounts:assign-role");
  if (!gate.ok) return { ok: false, reason: "FORBIDDEN" };

  // Before the lookup: the answer does not depend on the target's state, and
  // an administrator should not learn anything from the shape of this refusal.
  if (callerId === targetUserId) {
    return { ok: false, reason: "CANNOT_CHANGE_OWN_ROLE" };
  }

  const [row] = await getDb()
    .update(users)
    .set({ role, updatedAt: new Date() })
    .where(eq(users.id, targetUserId))
    .returning({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      role: users.role,
      emailVerifiedAt: users.emailVerifiedAt,
      createdAt: users.createdAt,
    });

  // No rows updated means no such account. Reported rather than invented: an
  // administrator typing an id that does not exist wants to be told.
  if (!row) return { ok: false, reason: "NOT_FOUND" };

  return {
    ok: true,
    value: {
      id: row.id,
      email: row.email,
      displayName: row.displayName,
      role: row.role,
      emailVerified: row.emailVerifiedAt !== null,
      createdAt: row.createdAt,
    },
  };
}
