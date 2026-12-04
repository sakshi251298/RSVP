import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { sessions, users } from "@/db/schema";
import { hashPassword, verifyPassword } from "@/auth/password";
import { SESSION_MAX_AGE_SECONDS } from "@/auth/session-cookie";
import { generateToken, hashToken } from "@/lib/tokens";
import { sendVerificationEmail } from "@/services/email-verification";

/**
 * Signup, sign-in and sign-out.
 *
 * This module adds the part that **proves identity**. It does not add a session
 * concept: a signed-in person gets a row in the same `sessions` table the test
 * factories have always inserted into, carried by the same opaque token, read
 * by the same `getCurrentUser`, with the same expiry and the same
 * `revoked_at`. There is nothing new here to revoke and no second kind of
 * credential to reason about — which is the whole reason sign-out can be two
 * lines.
 *
 * The password itself exists only as a parameter on the way to
 * `auth/password`. It is never returned, never stored except as an Argon2id
 * hash, never logged, and never placed on an error.
 */

export interface AuthedUser {
  id: string;
  email: string;
}

/**
 * The shortest password accepted.
 *
 * Twelve characters, and no composition rules — no "one capital, one digit, one
 * symbol". Length is the only requirement that reliably buys entropy; the
 * composition rules buy almost none and reliably produce `Password1!`, which is
 * in every list an attacker owns. NIST dropped them for the same reason.
 */
export const MIN_PASSWORD_LENGTH = 12;

/**
 * An upper bound, because Argon2id's cost is paid by this server and the
 * request body is whatever the caller sent. Without it a megabyte of
 * "password" is a free way to spend our CPU. 1024 is far past any passphrase a
 * person types and far below anything that costs us.
 */
export const MAX_PASSWORD_LENGTH = 1024;

/**
 * One person, one account, however they capitalised it.
 *
 * Nobody remembers whether they signed up as `Aisha@` or `aisha@`, and two rows
 * would mean a person locked out of their own households by a shift key. The
 * local part of an address is technically case-sensitive, but no mail provider
 * a guest of this app uses treats it that way, and the cost of being wrong in
 * the other direction is much higher than the cost of being wrong here.
 *
 * Lowercasing on the way in rather than comparing with `lower(email)` on the
 * way out: the existing `users_email_uq` constraint then does the work, with no
 * functional index to add and no chance of a read path that forgot to fold.
 */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/** Postgres unique-violation. The email was taken between our check and ours. */
const UNIQUE_VIOLATION = "23505";

export type SignUpResult =
  | { ok: true; token: string; user: AuthedUser }
  | { ok: false; reason: "EMAIL_TAKEN" };

/**
 * Create the account and sign the person in, in that order and atomically
 * enough: the session is only minted once the user row exists.
 *
 * The duplicate email is caught from the constraint rather than by selecting
 * first. A read-then-insert has a window — two signups on the same address in
 * the same instant both see nothing and both insert — and the constraint is
 * the thing that is actually true. The select-first version would also be a
 * second place for the answer to be wrong.
 */
export async function signUp(input: {
  email: string;
  password: string;
  displayName?: string | null;
}): Promise<SignUpResult> {
  const email = normalizeEmail(input.email);
  const passwordHash = await hashPassword(input.password);

  let user: AuthedUser;
  try {
    const [row] = await getDb()
      .insert(users)
      .values({
        email,
        passwordHash,
        displayName: input.displayName ?? null,
      })
      .returning({ id: users.id, email: users.email });
    user = row;
  } catch (cause) {
    if (isUniqueViolation(cause)) return { ok: false, reason: "EMAIL_TAKEN" };
    // Anything else is a real fault and belongs in the logs — but the password
    // is in scope here, so the original error is re-thrown untouched rather
    // than wrapped in a message built from the input.
    throw cause;
  }

  // The verification link goes out before the session is minted, and a failure
  // to send is *not* swallowed. A signup that quietly produced an account with
  // no way to verify it would leave the person unable to invite anybody and
  // with nothing to tell them why; the user row survives, so retrying the
  // signup reports EMAIL_TAKEN and the person can ask for the link from
  // `/verify` instead. That is a worse-looking failure than a silent one and a
  // much better one to have.
  await sendVerificationEmail({
    id: user.id,
    email: user.email,
    displayName: input.displayName ?? null,
  });

  return { ok: true, token: await mintSession(user.id), user };
}

/**
 * Is this (or anything it wraps) Postgres saying the email was taken?
 *
 * The chain has to be walked, not just the top error inspected. Drizzle 0.45
 * wraps driver errors in a `DrizzleQueryError` and hangs the `pg` error off
 * `.cause`, so a check on the outermost `code` finds nothing and the duplicate
 * signup becomes a 500 — which is what the first run of these tests did.
 * Walking also means a future driver or ORM upgrade that adds or removes a
 * layer does not quietly turn a 409 back into a 500.
 */
function isUniqueViolation(cause: unknown): boolean {
  for (let depth = 0, current = cause; current && depth < 5; depth += 1) {
    if (typeof current !== "object") return false;
    if ((current as { code?: unknown }).code === UNIQUE_VIOLATION) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * The result of a sign-in attempt, and the reason the oracle is closed.
 *
 * Failure carries **no reason at all**. Not an enum, not a flag, not a nullable
 * user — nothing a route handler could switch on even by accident. The usual
 * way a sign-in form becomes an account-discovery oracle is not malice; it is a
 * service that returns `"NO_SUCH_USER" | "BAD_PASSWORD"` because that seemed
 * more informative, and a handler six months later that logs it, or sets a
 * different status, or renders a kinder message for one of them. A caller
 * cannot leak a distinction it was never given.
 */
export type SignInResult =
  | { ok: true; token: string; user: AuthedUser }
  | { ok: false };

const FAILED: SignInResult = { ok: false };

/**
 * Check an email and password, and on success mint a session.
 *
 * Both failure paths — no such account, and wrong password — do the same work
 * and return the same value. An unknown email still pays for a full Argon2id
 * hash inside `verifyPassword`, so the two cases take comparable time; a
 * version that returned early on a missing user would answer a non-existent
 * address in a millisecond and a real one in fifty, and the form would be an
 * account-discovery oracle by stopwatch even with identical response bodies.
 */
export async function signIn(input: {
  email: string;
  password: string;
}): Promise<SignInResult> {
  const email = normalizeEmail(input.email);

  const [row] = await getDb()
    .select({
      id: users.id,
      email: users.email,
      passwordHash: users.passwordHash,
    })
    .from(users)
    .where(eq(users.email, email))
    .limit(1);

  // `verifyPassword(null, ...)` is not a shortcut: it hashes anyway and
  // returns false, so this branch costs what the real one costs.
  const matches = await verifyPassword(row?.passwordHash ?? null, input.password);
  if (!row || !matches) return FAILED;

  return {
    ok: true,
    token: await mintSession(row.id),
    user: { id: row.id, email: row.email },
  };
}

/**
 * End this session everywhere, not just on this browser.
 *
 * `revoked_at` is the column `getCurrentUser` already checks, so one update
 * kills the token for the cookie and for anything holding it as a bearer
 * credential. Clearing the cookie alone would leave a live session behind,
 * which is the thing a person pressing "sign out" on a shared machine is
 * trying to prevent.
 *
 * Already-revoked rows are left alone — `revoked_at` keeps the time of the
 * first revocation — and an unknown token is not an error. Sign-out answers
 * the same way whatever it was given: a 401 here would tell a caller which
 * tokens are live.
 */
export async function signOut(token: string | null, now = new Date()): Promise<void> {
  if (!token) return;

  await getDb()
    .update(sessions)
    .set({ revokedAt: now })
    .where(
      and(eq(sessions.tokenHash, hashToken(token)), isNull(sessions.revokedAt)),
    );
}

/**
 * A new row in the existing `sessions` table.
 *
 * The expiry matches the cookie's `Max-Age` exactly, from the same constant.
 * Two numbers here would mean either a cookie the browser keeps sending after
 * the server stopped accepting it, or a session the server honours after the
 * browser has forgotten it.
 */
async function mintSession(userId: string): Promise<string> {
  const token = generateToken();
  await getDb()
    .insert(sessions)
    .values({
      userId,
      tokenHash: hashToken(token),
      expiresAt: new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000),
    });
  return token;
}
