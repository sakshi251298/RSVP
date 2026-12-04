import { and, eq, isNull, or, gt } from "drizzle-orm";
import { getDb } from "@/db/client";
import { sessions, users, type UserRole } from "@/db/schema";
import { bearerToken, hashToken } from "@/lib/tokens";

export interface CurrentUser {
  id: string;
  email: string;
  /**
   * The role as the `users` row has it **at this moment**, not as it was when
   * the session was minted. See the note on `getCurrentUser`.
   */
  role: UserRole;
}

/**
 * The project's one way to find out who is calling: a bearer token hashed and
 * looked up in `sessions`.
 *
 * A session row exists because a factory, or a real sign-in, inserted it.
 * Ownership checks compare against the id this returns, which is why it has to
 * be real rather than mocked: tests that prove "another user cannot read my
 * families" must not be asserting on a stubbed helper.
 *
 * Takes a plain `Request`, never `next/headers`, so route handlers stay callable
 * from the test harness.
 *
 * ## Why the role is joined in here rather than stamped on the session
 *
 * This query already joins `users` to get the email, so the role costs
 * nothing extra — and reading it on every request is what makes "role changes
 * take effect on the next request" true by construction rather than by
 * diligence.
 *
 * The alternative is to copy the role onto the `sessions` row at sign-in, or
 * into a signed cookie, which is how this usually goes wrong: a demotion then
 * does nothing until the person's week-long session expires or somebody
 * remembers to revoke it, and the window in which a just-demoted account still
 * holds admin rights is exactly the window an administrator was trying to
 * close. There is no cached copy of the role anywhere in this app, so there is
 * nothing to invalidate.
 *
 * Note what this does **not** do: it reports the role, it does not consult it.
 * Deciding is `auth/permissions` and `services/authorization`.
 */
export async function getCurrentUser(
  request: Request,
  now: Date = new Date(),
): Promise<CurrentUser | null> {
  const token = bearerToken(request);
  if (!token) return null;

  const rows = await getDb()
    .select({ id: users.id, email: users.email, role: users.role })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(
      and(
        eq(sessions.tokenHash, hashToken(token)),
        isNull(sessions.revokedAt),
        or(isNull(sessions.expiresAt), gt(sessions.expiresAt, now)),
      ),
    )
    .limit(1);

  return rows[0] ?? null;
}
