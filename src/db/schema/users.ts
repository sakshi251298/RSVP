import { pgTable, uuid, text, timestamp, unique } from "drizzle-orm/pg-core";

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
 * than by returning early — see the note in `verifyPassword`. Email
 * verification and RBAC remain out of scope.
 */
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    displayName: text("display_name"),
    passwordHash: text("password_hash"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [unique("users_email_uq").on(t.email)],
);
