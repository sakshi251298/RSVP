import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

/**
 * A person who can own families and host events.
 *
 * `password_hash` is the only credential this app holds: an Argon2id PHC
 * string, produced and checked by `src/auth/password.ts` and read nowhere
 * else. It is **nullable**, deliberately —
 *
 *   - rows predating password signup exist (the demo seed, every test factory
 *     user), and backfilling them would mean inventing a password nobody knows;
 *   - a later ticket adds sign-in by emailed link, where a user legitimately
 *     has no password at all.
 *
 * So a null hash means "this account cannot be signed into with a password",
 * which the verifier has to refuse at the same cost as a wrong password rather
 * than by returning early — see the note in `verifyPassword`. RBAC remains out
 * of scope.
 *
 * **Email verification (KAN-16) is four columns and no new table.** A pending
 * verification belongs to exactly one account and is replaced rather than
 * accumulated, so a `verifications` table would hold at most one row per user
 * and buy nothing but a join:
 *
 *   - `email_verified_at` — the whole of the account's state. NULL means
 *     unverified, and `services/email-verification` is the only thing that
 *     writes it. It is also what makes the link **single use**: a second visit
 *     finds the column already set and says so, rather than failing blankly.
 *   - `verification_token_version` — incremented by every issue, which is what
 *     makes the previous link stop matching. It starts at **0**, meaning "no
 *     link has ever been issued": the first issue makes it 1, so there is no
 *     version whose token was minted twice for two different links.
 *   - `verification_token_hash` — the lookup key, and the only thing stored.
 *     The token itself is an HMAC of (kind, user id, version) and is never
 *     written anywhere, so a database dump yields no working link. Unique,
 *     because the lookup is a single indexed query by hash.
 *   - `verification_expires_at` — when the link stops working. It has to be a
 *     column: the token is a bare digest with no room for a claim, so the
 *     expiry cannot travel inside it the way a JWT's would.
 */
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    displayName: text("display_name"),
    passwordHash: text("password_hash"),
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    verificationTokenVersion: integer("verification_token_version")
      .notNull()
      .default(0),
    verificationTokenHash: text("verification_token_hash"),
    verificationExpiresAt: timestamp("verification_expires_at", {
      withTimezone: true,
    }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("users_email_uq").on(t.email),
    unique("users_verification_token_hash_uq").on(t.verificationTokenHash),
  ],
);
