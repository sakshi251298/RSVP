import { pgTable, uuid, text, timestamp, boolean } from "drizzle-orm/pg-core";
import { families } from "./families";

/**
 * A member of a household. `email` and `phone` are optional on purpose: children
 * and relatives without email still count toward the household, and the
 * invitation fan-out reports them as skipped rather than dropping them.
 *
 * `isActive` exists so that a member referenced by a historical RSVP is
 * deactivated rather than deleted. `notificationsOptOut` is nullable and unused
 * in this ticket — the spec's deferred per-member opt-out, carried now so it
 * does not become a migration over live data.
 */
export const familyMembers = pgTable("family_members", {
  id: uuid("id").primaryKey().defaultRandom(),
  familyId: uuid("family_id")
    .notNull()
    .references(() => families.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  email: text("email"),
  phone: text("phone"),
  relationship: text("relationship"),
  isActive: boolean("is_active").notNull().default(true),
  notificationsOptOut: boolean("notifications_opt_out"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
