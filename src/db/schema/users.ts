import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

/**
 * The roles from the requirements, in one place, ordered least to most
 * privileged.
 *
 * GUEST is deliberately **not** here. The requirements list it alongside the
 * others, but describe it there as "unauthenticated invitee — not an account",
 * and that is exactly what it is in this codebase: a guest holds a capability
 * token and has no `users` row to carry a role on. Including GUEST would
 * create a role nothing can ever be, and invite a future reader to treat "has
 * a role" and "is authenticated" as separate questions.
 *
 * `text` with an enum rather than a Postgres `ENUM` type, matching
 * `EVENT_STATUSES` and `RSVP_STATUSES`: Drizzle still narrows the TypeScript
 * type to the union, and adding a role later alters one check constraint
 * rather than mutating a type other tables may come to depend on.
 */
export const USER_ROLES = ["USER", "MANAGER", "ADMIN"] as const;

export type UserRole = (typeof USER_ROLES)[number];

/**
 * What a new account is, and the only role self-service signup can produce.
 *
 * Named rather than spelled "USER" at each site so that the signup path, the
 * column default and the tests cannot drift apart.
 */
export const DEFAULT_USER_ROLE: UserRole = "USER";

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
 * than by returning early — see the note in `verifyPassword`.
 *
 * **The role (KAN-18) is one column and no join table.** The data model in the
 * requirements names `Role` and `UserRole` as separate entities, which is the
 * shape you need for many roles per user. This app has one: every rule in the
 * requirements reads "a USER can…", "an ADMIN can…", and nothing anywhere
 * asks what happens to somebody who is both. A join table would therefore hold
 * exactly one row per user, and buy a join plus a new question — which of the
 * two rows wins — that the product has no answer for. One column, and
 * `services/authorization` is the only thing that reads it to decide anything.
 *
 * It is emphatically **not** a replacement for ownership. `owner_id` on
 * `families` and `host_id` on `events` still decide who may touch a row, and
 * no role in this column widens that: see the long note in
 * `auth/permissions`.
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
    /**
     * What this account may do that is not about what it owns.
     *
     * `notNull().default("USER")`, so a row inserted by a path that names no
     * role is a USER rather than a null: there is no account without a role,
     * and nothing downstream has to decide what one would mean. The default is
     * in the database as well as in the insert deliberately — the migration
     * backfills every existing row to USER by the same rule, and a future
     * insert from a seed script or a psql session lands on the safe value
     * rather than the privileged one.
     */
    role: text("role", { enum: USER_ROLES })
      .notNull()
      .default(DEFAULT_USER_ROLE),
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
