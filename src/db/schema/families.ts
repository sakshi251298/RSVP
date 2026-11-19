import { pgTable, uuid, text, timestamp, boolean } from "drizzle-orm/pg-core";
import { users } from "./users";

/**
 * A household. Owned by a user and reusable across events — a family invited to
 * ten events is one row.
 *
 * `ownerId` is nullable for exactly one reason: an ad-hoc household created when
 * a guest arrives through an event's general link has no registered owner. That
 * guest is the owner by construction and holds the response token instead.
 * `isAdHoc` marks those rows so the dashboard and family list can exclude them.
 */
export const families = pgTable("families", {
  id: uuid("id").primaryKey().defaultRandom(),
  ownerId: uuid("owner_id").references(() => users.id, {
    onDelete: "cascade",
  }),
  name: text("name").notNull(),
  isAdHoc: boolean("is_ad_hoc").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
