import { pgTable, uuid, text, timestamp, unique } from "drizzle-orm/pg-core";

/**
 * Minimal Phase 1 stand-in. KAN-2 scope is ownership only: a user row exists so
 * families, events and sessions can point at it. Signup, passwords, email
 * verification and RBAC are Phase 1 and deliberately absent.
 */
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    email: text("email").notNull(),
    displayName: text("display_name"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [unique("users_email_uq").on(t.email)],
);
