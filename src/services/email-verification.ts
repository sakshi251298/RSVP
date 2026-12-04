import { and, eq, isNull, sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { users } from "@/db/schema";
import { deriveToken, hashToken } from "@/lib/tokens";
import { getEmailSender } from "@/email";
import { verificationEmail } from "@/email/messages";

/**
 * Proving an address belongs to the account that claimed it.
 *
 * Everything about verification is here: issuing a link, following one, and
 * the gate that says what an unverified account may not do. Three reasons it
 * is one module rather than a check in each route —
 *
 *   - **The gate has to be unforgettable.** "An unverified account cannot
 *     create events or invite anyone" is a rule about two operations, and both
 *     of them already live behind a service function that takes the caller's
 *     id. Putting the check there makes it part of the operation; putting it in
 *     the route handlers makes it a thing somebody has to remember to repeat in
 *     the third route that creates an event. `createEvent` and `inviteFamily`
 *     call `requireVerified` and return a refusal the route only translates.
 *   - **The token rule has to be stated once.** Derived, never stored; see
 *     below.
 *   - **Nothing else needs to know.** No other module reads
 *     `email_verified_at`; the dashboard, the public RSVP path and the reminder
 *     sweep are all untouched by this ticket, because none of them is a host
 *     reaching other people for the first time.
 *
 * ## Why the token is derived and not stored
 *
 * The same reasoning as every other capability link in this app — see the long
 * note on `deriveToken` — and it lands in the same place:
 *
 *   - **Nothing usable at rest.** The token is `HMAC(secret,
 *     "email-verification:<user id>:<version>")`. The column holds its SHA-256,
 *     which is the lookup key and is not a link. A database dump without
 *     `TOKEN_SECRET` yields no way to verify anybody's address — which matters
 *     here as much as anywhere, because verifying an address is what unlocks
 *     the ability to send mail to other people.
 *   - **Regenerable.** `verificationTokenFor` recomputes the current link from
 *     the row, so the same link can be put in front of the person again
 *     without rotating anything.
 *   - **Rotatable.** `issueVerification` increments the version, so the
 *     previous link stops matching the moment a new one is issued. A re-send is
 *     a rotation, deliberately: two live links into one account is two things
 *     to expire and one more to leak.
 *
 * The kind in the message (`"email-verification"`) is what stops a token minted
 * for an invitation from being replayed here, even though a user id and an
 * invitation id are both UUIDs.
 */

/**
 * How long a link lasts: 24 hours.
 *
 * Long enough that somebody who signed up in the evening and opened their mail
 * the next morning is fine, and short enough that a link sitting in a mailbox
 * that is later compromised is usually already dead. It is not shorter because
 * the failure is unpleasant and asymmetric: an expired link costs the person a
 * round trip through "send me another", and the only thing a live one lets an
 * attacker do is confirm an address they already control the mail for.
 */
export const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;

/** The current link for a row, recomputed rather than read out of it. */
export function verificationTokenFor(user: {
  id: string;
  verificationTokenVersion: number;
}): string | null {
  if (user.verificationTokenVersion < 1) return null;
  return deriveToken(
    "email-verification",
    user.id,
    user.verificationTokenVersion,
  );
}

/**
 * Issue a fresh link for an account and return it.
 *
 * The version is incremented in the same statement that writes the hash, and
 * the new token is derived from the version the database came back with rather
 * than from one read earlier. Two concurrent issues therefore produce two
 * different versions and the second one wins outright; a read-then-write would
 * let both compute the same version and leave one caller holding a token whose
 * hash was never stored.
 *
 * Does not send anything. Sending is `sendVerificationEmail`, so the two tests
 * — "the link is right" and "the mail went out" — do not have to be the same
 * test.
 */
export async function issueVerification(
  userId: string,
  now: Date = new Date(),
): Promise<string> {
  const version = await bumpVersion(userId, now);
  const token = deriveToken("email-verification", userId, version);

  // The hash is written in a second statement because it is a function of the
  // version the first one produced. A row is briefly carrying a stale hash with
  // a new version, and that is the safe direction to be wrong in: during that
  // window no token matches, rather than an old one still matching.
  await getDb()
    .update(users)
    .set({ verificationTokenHash: hashToken(token) })
    .where(and(eq(users.id, userId), eq(users.verificationTokenVersion, version)));

  return token;
}

async function bumpVersion(userId: string, now: Date): Promise<number> {
  const [row] = await getDb()
    .update(users)
    .set({
      verificationTokenVersion: sql`${users.verificationTokenVersion} + 1`,
      verificationExpiresAt: new Date(now.getTime() + VERIFICATION_TTL_MS),
      updatedAt: now,
    })
    .where(eq(users.id, userId))
    .returning({ version: users.verificationTokenVersion });

  if (!row) throw new Error("Cannot issue a verification link for no account.");
  return row.version;
}

/** Issue a link and mail it. The one path a person is meant to arrive by. */
export async function sendVerificationEmail(
  user: { id: string; email: string; displayName?: string | null },
  now: Date = new Date(),
): Promise<void> {
  const token = await issueVerification(user.id, now);
  await getEmailSender().send(
    verificationEmail(user.email, token, {
      recipientName: user.displayName ?? null,
    }),
  );
}

/**
 * Why a re-send did not happen. Rate limiting is **not** in here: the limit is
 * policy about traffic, it lives in `auth/verification-limit`, and it is
 * checked before this is called so that a refused request costs no query.
 */
export type ResendResult =
  | { ok: true }
  | { ok: false; reason: "ALREADY_VERIFIED" | "NO_ACCOUNT" };

/**
 * Send the link again, to the address on the account and nowhere else.
 *
 * It takes a user id, never an address, and that is the whole of its threat
 * model: a caller cannot name a recipient, so there is no way to use this to
 * find out whether an address has an account or to post mail to a stranger.
 *
 * An already-verified account is refused rather than quietly obliged. Saying
 * so is not an oracle — the caller is the account — and sending a link that
 * would answer "already verified" when followed is the blank failure this
 * ticket exists to remove.
 */
export async function resendVerification(
  userId: string,
  now: Date = new Date(),
): Promise<ResendResult> {
  const [row] = await getDb()
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      emailVerifiedAt: users.emailVerifiedAt,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  if (!row) return { ok: false, reason: "NO_ACCOUNT" };
  if (row.emailVerifiedAt !== null) {
    return { ok: false, reason: "ALREADY_VERIFIED" };
  }

  await sendVerificationEmail(row, now);
  return { ok: true };
}

/**
 * What following a link did, and — when it did nothing — why.
 *
 * The reasons are distinguished on purpose, which is the opposite of the choice
 * `signIn` makes, and for a reason that holds in both places: an oracle is only
 * an oracle if it tells the holder something they did not already know.
 * "Expired" and "already verified" are facts about a token the person is
 * holding, so saying which one is the case leaks nothing and is the difference
 * between a page that explains itself and a page that says "no".
 *
 * `UNKNOWN` deliberately covers both "never issued" and "superseded by a newer
 * link": the two are indistinguishable from the hash alone, and there is
 * nothing useful to say about either beyond offering a fresh link.
 */
export type VerifyEmailResult =
  | { ok: true; userId: string; email: string }
  | { ok: false; reason: "UNKNOWN" | "EXPIRED" | "ALREADY_VERIFIED" };

/**
 * Follow a link.
 *
 * **Single use** is `email_verified_at`, not a deleted row: the token is left
 * in place once it has been spent, so the second visit — the one a mail client
 * that prefetches links causes, or the person pressing back — finds the account
 * and can say "that is already done" instead of "no such link". A token that
 * had been erased on use would make the successful case and the forged case
 * look identical, which is the blank failure the ticket is about.
 *
 * The write is conditional on `email_verified_at IS NULL`, so two simultaneous
 * visits cannot both report success: the second updates no rows and is reported
 * as already verified, which is true.
 */
export async function verifyEmail(
  token: string,
  now: Date = new Date(),
): Promise<VerifyEmailResult> {
  const [row] = await getDb()
    .select({
      id: users.id,
      email: users.email,
      emailVerifiedAt: users.emailVerifiedAt,
      expiresAt: users.verificationExpiresAt,
    })
    .from(users)
    .where(eq(users.verificationTokenHash, hashToken(token)))
    .limit(1);

  if (!row) return { ok: false, reason: "UNKNOWN" };
  if (row.emailVerifiedAt !== null) {
    return { ok: false, reason: "ALREADY_VERIFIED" };
  }
  if (row.expiresAt === null || row.expiresAt.getTime() < now.getTime()) {
    return { ok: false, reason: "EXPIRED" };
  }

  const [verified] = await getDb()
    .update(users)
    .set({ emailVerifiedAt: now, updatedAt: now })
    .where(and(eq(users.id, row.id), isNull(users.emailVerifiedAt)))
    .returning({ id: users.id, email: users.email });

  if (!verified) return { ok: false, reason: "ALREADY_VERIFIED" };
  return { ok: true, userId: verified.id, email: verified.email };
}

/**
 * The gate.
 *
 * One query, one answer, called by the operations that reach other people:
 * `createEvent` and `inviteFamily`. It takes a user id rather than a request,
 * so it cannot be satisfied by anything a caller sent — and so it is callable
 * from a service that has no `Request` in scope, which is the whole point of
 * putting it there rather than in the route.
 *
 * Note what is *not* gated, because the line matters: signing up, signing in,
 * signing out, and everything a host does to their own households. A person
 * can set up their family list before they get to their inbox; they cannot
 * send a single message to anybody until the address is proved.
 */
export type VerificationGate = { ok: true } | { ok: false; reason: "EMAIL_UNVERIFIED" };

const UNVERIFIED: VerificationGate = { ok: false, reason: "EMAIL_UNVERIFIED" };

export async function requireVerified(userId: string): Promise<VerificationGate> {
  const [row] = await getDb()
    .select({ emailVerifiedAt: users.emailVerifiedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);

  // A missing row fails the gate rather than passing it. The caller is
  // authenticated, so this should not happen; if it somehow does, "no" is the
  // answer that cannot be exploited.
  if (!row || row.emailVerifiedAt === null) return UNVERIFIED;
  return { ok: true };
}

/** Is this account verified? For pages that need to say so, not to gate. */
export async function isVerified(userId: string): Promise<boolean> {
  return (await requireVerified(userId)).ok;
}
