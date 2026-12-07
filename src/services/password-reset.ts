import { and, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { sessions, users } from "@/db/schema";
import { hashPassword } from "@/auth/password";
import { deriveToken, hashToken } from "@/lib/tokens";
import { getEmailSender } from "@/email";
import { passwordResetEmail } from "@/email/messages";
import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  normalizeEmail,
} from "@/services/auth";

/**
 * Setting a new password from an emailed link.
 *
 * ## It is the verification mechanism again, on purpose
 *
 * Everything about the token here is the shape `services/email-verification`
 * established three weeks earlier, and the resemblance is the design rather
 * than a coincidence:
 *
 *   - the token is `HMAC(secret, "password-reset:<user id>:<version>")`, so
 *     nothing usable is at rest and a dump without `TOKEN_SECRET` yields no
 *     working link;
 *   - the column holds its SHA-256, which is the lookup key and is not a link;
 *   - the expiry is a **column**, because a bare digest has nowhere to put a
 *     claim;
 *   - the version starts at **0**, meaning "never issued", so the first issue
 *     makes it 1 and no version's token is ever minted for two different links;
 *   - issuing increments the version, so the previous link stops matching the
 *     moment a new one is asked for.
 *
 * A second, differently-shaped token mechanism beside the first would be the
 * real cost here. The one with fewer readers stops being hardened alongside the
 * other, and the divergence is invisible until the neglected one is the one
 * that leaks. So: one mechanism, two kinds, and the kind is in the HMAC message
 * — which is what stops a verification token being replayed as a reset token
 * for the same account at the same version. There is a test for exactly that.
 *
 * ## What is different, and why
 *
 * Three things, all of them because a reset link **sets a credential** where a
 * verification link only confirms an address:
 *
 *   - **The window is an hour, not a day.** See `RESET_TTL_MS`.
 *   - **Completing a reset bumps the version too**, not only on issue. The
 *     spent link has to stop opening the form, and bumping is how a link stops
 *     matching in this scheme. `password_reset_used_at` is what lets the second
 *     visit still be *answered* rather than failing blankly.
 *   - **Completing a reset revokes every session.** See
 *     `completePasswordReset`.
 *
 * ## The oracle, and the one part of it this file cannot close
 *
 * `requestPasswordReset` returns **nothing**. Not a result, not a boolean, not
 * a nullable user — there is nothing a route handler could switch on even by
 * accident, which is the same construction `signIn` uses and for the same
 * reason: the usual way a reset form becomes an account-discovery oracle is not
 * malice, it is a service that helpfully reported `NO_ACCOUNT` and a handler
 * six months later that logged it, or set a different status, or rendered a
 * kinder page. A caller cannot leak a distinction it was never given.
 *
 * What that does **not** close is timing. A registered address costs two
 * writes and a send; an unregistered one costs a single indexed select and
 * returns. Under a real transport the difference is a network round trip and is
 * measurable with enough samples. It is stated here rather than papered over
 * because the honest options are all worse:
 *
 *   - **Hash a dummy password / sleep to pad.** A fixed pad is still a
 *     different distribution, and a pad long enough to cover a provider's
 *     tail latency makes every honest request wait for it.
 *   - **Send to the unknown address anyway.** That is posting mail to
 *     strangers from this domain, which is a worse problem than the one it
 *     solves.
 *   - **Queue the send and answer immediately.** This is the real fix, and it
 *     needs a job queue this app does not have. When one arrives, the send
 *     moves behind it and the remaining difference is two writes.
 *
 * So the claim made and tested is the one the ticket asks for and the one that
 * matters at the volumes a form like this is probed at: status, body and every
 * header are identical, byte for byte, whether or not the address is
 * registered. The rate limit is what stops anyone gathering the samples the
 * timing side-channel would need.
 */

/**
 * How long a reset link lasts: one hour.
 *
 * Deliberately a twenty-fourth of the verification window, because the two
 * links are worth very different things to somebody who is not their owner. A
 * live verification link lets a stranger confirm an address they already read
 * the mail for; a live reset link lets them take the account. The things that
 * leak a link — a shared machine's browser history, a forwarded message, a
 * mailbox compromised later — all leak it for as long as it lives, so this one
 * lives about as long as the person needs to walk from their inbox to the form.
 *
 * It is not shorter than an hour because the failure is a dead end for an
 * honest person: a link that expired while they were looking for their password
 * manager costs them a second trip through the form, and a reset is already
 * what somebody does on a bad day.
 */
export const RESET_TTL_MS = 60 * 60 * 1000;

/** The current reset link for a row, recomputed rather than read out of it. */
export function resetTokenFor(user: {
  id: string;
  passwordResetTokenVersion: number;
}): string | null {
  if (user.passwordResetTokenVersion < 1) return null;
  return deriveToken("password-reset", user.id, user.passwordResetTokenVersion);
}

/**
 * Issue a fresh reset link for an account and return it.
 *
 * The version is incremented in the same statement that writes the expiry, and
 * the token is derived from the version the database came back with rather than
 * one read earlier — so two concurrent requests produce two versions and the
 * second wins outright. A read-then-write would let both compute the same
 * version and leave one caller holding a token whose hash was never stored.
 *
 * `password_reset_used_at` is cleared here. Without that, the second reset an
 * account ever does would arrive already looking spent.
 *
 * Does not send anything, so "the link is right" and "the mail went out" need
 * not be the same test.
 */
export async function issuePasswordReset(
  userId: string,
  now: Date = new Date(),
): Promise<string> {
  const [row] = await getDb()
    .update(users)
    .set({
      passwordResetTokenVersion: sql`${users.passwordResetTokenVersion} + 1`,
      passwordResetExpiresAt: new Date(now.getTime() + RESET_TTL_MS),
      passwordResetUsedAt: null,
      updatedAt: now,
    })
    .where(eq(users.id, userId))
    .returning({ version: users.passwordResetTokenVersion });

  if (!row) throw new Error("Cannot issue a reset link for no account.");

  const token = deriveToken("password-reset", userId, row.version);

  // A second statement, because the hash is a function of the version the
  // first one produced. The row briefly carries a stale hash against a new
  // version, which is the safe direction to be wrong in: during that window no
  // token matches, rather than an old one still matching.
  await getDb()
    .update(users)
    .set({ passwordResetTokenHash: hashToken(token) })
    .where(
      and(
        eq(users.id, userId),
        eq(users.passwordResetTokenVersion, row.version),
      ),
    );

  return token;
}

/**
 * Ask for a reset link for an address.
 *
 * Returns nothing, whatever happened — see the oracle note above. An address
 * with no account produces no mail, no row, and no observable difference.
 *
 * It takes an **address** rather than a user id, which is the opposite of
 * `resendVerification` and is unavoidable: the whole point is that the person
 * cannot sign in, so there is no session to resolve an id from. That is
 * precisely why the identical-answer rule and the rate limit are not optional
 * here, and why both are tested at the route rather than taken on trust.
 *
 * An account with **no password at all** still gets a link. Those rows exist —
 * the demo seed, every test factory user, and a later ticket's sign-in-by-link
 * accounts — and refusing them would be both an oracle ("that address exists
 * but cannot reset") and wrong: setting a first password through a link proved
 * by mail is exactly as safe as replacing one.
 *
 * An **unverified** account also gets a link, and does not become verified by
 * using it. Those are two different claims — "this address reaches you" and
 * "you hold the password" — and conflating them would let a reset stand in for
 * the verification step that guards sending mail to other people.
 */
export async function requestPasswordReset(
  email: string,
  now: Date = new Date(),
): Promise<void> {
  const [row] = await getDb()
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
    })
    .from(users)
    .where(eq(users.email, normalizeEmail(email)))
    .limit(1);

  if (!row) return;

  const token = await issuePasswordReset(row.id, now);
  await getEmailSender().send(
    passwordResetEmail(row.email, token, {
      recipientName: row.displayName ?? null,
    }),
  );
}

/**
 * What following a reset link did, and — when it did nothing — why.
 *
 * The reasons are distinguished, which is safe for the same reason it is safe
 * on the verification outcome page: every one of these is a fact about a token
 * the reader is already holding, and none of them names an account or says
 * whether any address is registered. "Expired" and "already used" are
 * genuinely different situations with different next steps, and a page that
 * said only "no" for both would send somebody back to their inbox for a link
 * they already have.
 *
 * `UNKNOWN` covers "never issued", "mistyped", "replaced by a newer link" and
 * "spent long enough ago that a newer link rotated it". They are
 * indistinguishable from the hash alone and there is nothing useful to say
 * about any of them beyond offering a fresh link.
 */
export type CompleteResetResult =
  | { ok: true; userId: string }
  | { ok: false; reason: "UNKNOWN" | "EXPIRED" | "USED" | "WEAK_PASSWORD" };

/**
 * Is this link still worth showing a form for, without spending it?
 *
 * The page at the end of a reset link has to decide what to render *before*
 * anybody types a password: a form, or an explanation. It cannot call
 * `completePasswordReset` to find out, because that sets a password — and it
 * must not spend the token merely by being looked at, or a mail client that
 * prefetches links would consume every reset link before its owner clicked it.
 *
 * So this is the read-only half: the same three checks, in the same order,
 * against the same row, with no write. It shares its reasons with the
 * completing path (minus `WEAK_PASSWORD`, which is about the password and not
 * about the link) so the page has one set of outcomes to word rather than two
 * that can drift apart.
 *
 * **It is not a security check.** The real decision is made again inside
 * `completePasswordReset`, under a conditional write. A page that trusted this
 * and a `completePasswordReset` that trusted the page would be a check-then-use
 * gap; the write re-reads precisely so this one does not have to be trusted.
 */
export type InspectResetResult =
  | { ok: true }
  | { ok: false; reason: "UNKNOWN" | "EXPIRED" | "USED" };

export async function inspectResetLink(
  token: string,
  now: Date = new Date(),
): Promise<InspectResetResult> {
  const [row] = await getDb()
    .select({
      usedAt: users.passwordResetUsedAt,
      expiresAt: users.passwordResetExpiresAt,
    })
    .from(users)
    .where(eq(users.passwordResetTokenHash, hashToken(token)))
    .limit(1);

  if (!row) return { ok: false, reason: "UNKNOWN" };
  if (row.usedAt !== null) return { ok: false, reason: "USED" };
  if (row.expiresAt === null || row.expiresAt.getTime() < now.getTime()) {
    return { ok: false, reason: "EXPIRED" };
  }
  return { ok: true };
}

/**
 * Follow a reset link and set the password.
 *
 * ### The password is checked before the token is spent
 *
 * `WEAK_PASSWORD` leaves the link alive, deliberately. The person is standing
 * in front of the form with a password their manager generated and a length
 * rule they have just failed; consuming the token on that would send them back
 * to their inbox for a new link, which is a dead end for a mistake that is not
 * really one. The bound is the same pair signup uses, from the same constants.
 *
 * ### Every session goes
 *
 * This is the part that is not in the verification mechanism at all, and it is
 * the reason a reset exists. Somebody resets a password because they think
 * their account is compromised — the laptop was stolen, the shared machine was
 * not signed out of, the password was in a breach dump. Leaving the attacker's
 * session alive defeats the entire point: they keep reading and writing with a
 * credential the new password does not touch.
 *
 * So `revoked_at` is set on every live row for the user, in one statement.
 * That is the column `getCurrentUser` already checks, so it kills the cookie
 * and anything holding the token as a bearer credential at once, with no second
 * notion of revocation to reason about.
 *
 * **Including the session of whoever is doing the reset**, which is worth
 * saying out loud because it is a choice. A person who still had a live session
 * and reset anyway is told to sign in again with the new password. The
 * alternative — spare the current browser — needs the reset path to know which
 * session is "current", and would hand an attacker who has both a stolen
 * session *and* the mailbox a way to keep theirs. The route therefore sets no
 * cookie on success; it sends the person to sign in.
 *
 * Already-revoked rows are left alone, so `revoked_at` keeps the time of the
 * first revocation.
 *
 * ### Order of writes
 *
 * The password, version and `used_at` go in one conditional statement, and the
 * revocation follows. The condition is `password_reset_used_at IS NULL` against
 * the version that was read, so two simultaneous visits cannot both report
 * success: the second updates no rows and is reported as `USED`, which is true.
 * Revoking after the password is set is the safe order — a crash between them
 * leaves the new password working and the old sessions alive for their natural
 * life, where the reverse would leave somebody signed out with a password they
 * do not know.
 */
export async function completePasswordReset(
  token: string,
  newPassword: string,
  now: Date = new Date(),
): Promise<CompleteResetResult> {
  const [row] = await getDb()
    .select({
      id: users.id,
      version: users.passwordResetTokenVersion,
      expiresAt: users.passwordResetExpiresAt,
      usedAt: users.passwordResetUsedAt,
    })
    .from(users)
    .where(eq(users.passwordResetTokenHash, hashToken(token)))
    .limit(1);

  if (!row) return { ok: false, reason: "UNKNOWN" };
  if (row.usedAt !== null) return { ok: false, reason: "USED" };
  if (row.expiresAt === null || row.expiresAt.getTime() < now.getTime()) {
    return { ok: false, reason: "EXPIRED" };
  }
  if (
    newPassword.length < MIN_PASSWORD_LENGTH ||
    newPassword.length > MAX_PASSWORD_LENGTH
  ) {
    return { ok: false, reason: "WEAK_PASSWORD" };
  }

  const passwordHash = await hashPassword(newPassword);

  const [updated] = await getDb()
    .update(users)
    .set({
      passwordHash,
      // The spent link stops matching: bumping the version changes what the
      // hash would be, and nothing recomputes the old one.
      passwordResetTokenVersion: sql`${users.passwordResetTokenVersion} + 1`,
      passwordResetUsedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(users.id, row.id),
        eq(users.passwordResetTokenVersion, row.version),
        isNull(users.passwordResetUsedAt),
      ),
    )
    .returning({ id: users.id });

  // Somebody else got there first, in the moment between the select and this.
  if (!updated) return { ok: false, reason: "USED" };

  await revokeEverySession(row.id, now);

  return { ok: true, userId: row.id };
}

/**
 * End every live session for an account.
 *
 * Its own function so that the one-line claim "a reset signs you out
 * everywhere" has one implementation and one name, rather than being an
 * `update` buried in the middle of a longer function where a future edit can
 * narrow its `where` clause without anybody reading it as a security change.
 */
async function revokeEverySession(userId: string, now: Date): Promise<void> {
  await getDb()
    .update(sessions)
    .set({ revokedAt: now })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)));
}
