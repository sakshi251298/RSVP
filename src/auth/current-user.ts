import { and, eq, isNull, or, gt } from "drizzle-orm";
import { getDb } from "@/db/client";
import { sessions, users } from "@/db/schema";
import { bearerToken, hashToken } from "@/lib/tokens";

export interface CurrentUser {
  id: string;
  email: string;
}

/**
 * The project's one way to find out who is calling: a bearer token hashed and
 * looked up in `sessions`.
 *
 * This is the whole of the Phase 1 stand-in. There is no signup, login, password
 * or role here on purpose — a session row exists because a factory (or, later,
 * a real login) inserted it. Ownership checks in later tickets compare against
 * the id this returns, which is why it has to be real rather than mocked: tests
 * that prove "another user cannot read my families" must not be asserting on a
 * stubbed helper.
 *
 * Takes a plain `Request`, never `next/headers`, so route handlers stay callable
 * from the test harness.
 */
export async function getCurrentUser(
  request: Request,
  now: Date = new Date(),
): Promise<CurrentUser | null> {
  const token = bearerToken(request);
  if (!token) return null;

  const rows = await getDb()
    .select({ id: users.id, email: users.email })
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
