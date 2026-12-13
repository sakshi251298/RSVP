import {
  pgTable,
  uuid,
  text,
  timestamp,
  boolean,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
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
 *
 * `isPrimary` marks the household's **main member**: the one whose response
 * credential may set every member's attendance, where any other member's sets
 * only their own. It defaults to the first member added — which for a
 * quick-added household is the only member — and the host can move it later.
 *
 * It is a flag on the member rather than a second kind of token, and that is
 * deliberate: the scope of a credential is resolved from this column at lookup
 * time, so promoting a different member needs no link reissued and revocation
 * and rotation keep using the machinery that already exists.
 */
export const familyMembers = pgTable(
  "family_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    familyId: uuid("family_id")
      .notNull()
      .references(() => families.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    email: text("email"),
    phone: text("phone"),
    relationship: text("relationship"),
    isActive: boolean("is_active").notNull().default(true),
    isPrimary: boolean("is_primary").notNull().default(false),
    notificationsOptOut: boolean("notifications_opt_out"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    /**
     * **At most one main member per household**, in the database rather than in
     * a service's good intentions. Partial, because the alternative —
     * `UNIQUE(family_id, is_primary)` — would also forbid a household having
     * two ordinary members, which is the entire point of a household.
     *
     * Written as raw SQL rather than `eq(t.isPrimary, true)`: drizzle-kit
     * renders a comparison's right-hand side as a bind placeholder, and `WHERE
     * is_primary = $1` is not something a migration file can run.
     */
    uniqueIndex("family_members_primary_uq")
      .on(t.familyId)
      .where(sql`${t.isPrimary}`),
  ],
);
