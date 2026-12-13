import { pgTable, uuid, text, timestamp, unique } from "drizzle-orm/pg-core";
import { events } from "./events";
import { familyMembers } from "./family-members";
import { rsvps } from "./rsvps";

export const ATTENDANCE_STATUSES = ["YES", "NO", "MAYBE"] as const;

/**
 * **Attendance is per person.** One row per (event, member): this is where a
 * household's answer actually lives now.
 *
 * `UNIQUE(event_id, family_member_id)` is to this table what
 * `UNIQUE(event_id, family_id)` is to `rsvps`, and for the same reason: a member
 * cannot end up with two contradictory states for one event, whoever wrote them
 * and however many tabs were open. Writes go through
 * `INSERT ... ON CONFLICT DO UPDATE`; never select-then-write.
 *
 * A member with **no row is unanswered**. There is no fourth status for it, so
 * nothing has to be written to express "has not said yet" — which is also what
 * makes adding a member to an invited household a no-op here rather than a
 * backfill.
 *
 * `rsvp_id` points at the household's envelope row. The envelope is where the
 * household's message lives and where concurrent writers serialise, so every
 * attendance row belongs to one; the service writes the envelope first and
 * guarantees that `rsvps.family_id` is the member's own family.
 *
 * `set_at` is the instant this person's state was last written, which is the
 * whole of the conflict rule: **last write wins per person**, whoever wrote it.
 * Sakshi accepting for four at 10:00 and her husband declining at 11:00 leaves
 * him declined — no arbitration, because the two writes are about two people.
 *
 * `set_by_family_member_id` is who wrote it: the member themselves, or the
 * household's main member answering on their behalf. It is a record, not a
 * permission — the authority check happens before the write — and it is null on
 * rows created by the KAN-44 migration, which had no writer to name.
 */
export const rsvpAttendance = pgTable(
  "rsvp_attendance",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    familyMemberId: uuid("family_member_id")
      .notNull()
      .references(() => familyMembers.id, { onDelete: "cascade" }),
    rsvpId: uuid("rsvp_id")
      .notNull()
      .references(() => rsvps.id, { onDelete: "cascade" }),
    status: text("status", { enum: ATTENDANCE_STATUSES }).notNull(),
    setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
    setByFamilyMemberId: uuid("set_by_family_member_id").references(
      () => familyMembers.id,
      { onDelete: "set null" },
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("rsvp_attendance_event_member_uq").on(t.eventId, t.familyMemberId),
  ],
);
