import { pgTable, uuid, text, integer, timestamp } from "drizzle-orm/pg-core";
import { rsvps } from "./rsvps";
import { familyMembers } from "./family-members";

/**
 * The individual names behind a household's response. Rewritten wholesale inside
 * the same transaction as the RSVP upsert (delete then insert for that rsvp_id),
 * so there is never a partial attendee list.
 *
 * `name` is stored as text rather than only as a member reference: a guest may
 * name someone who is not on the household's member list, and a deactivated
 * member's name must stay readable on a historical RSVP.
 *
 * `position` exists because the order the guest typed is the order the host
 * should read. All rows for one RSVP are inserted in a single statement and
 * therefore share `created_at` to the microsecond, so ordering by timestamp
 * (with a random UUID as tiebreak) returns the names shuffled — which showed up
 * as an intermittently failing test, not a crash. The order is data; it is
 * stored.
 */
export const rsvpAttendees = pgTable("rsvp_attendees", {
  id: uuid("id").primaryKey().defaultRandom(),
  rsvpId: uuid("rsvp_id")
    .notNull()
    .references(() => rsvps.id, { onDelete: "cascade" }),
  familyMemberId: uuid("family_member_id").references(() => familyMembers.id, {
    onDelete: "set null",
  }),
  name: text("name").notNull(),
  position: integer("position").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
