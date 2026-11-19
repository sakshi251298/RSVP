import { pgTable, uuid, text, timestamp } from "drizzle-orm/pg-core";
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
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});
