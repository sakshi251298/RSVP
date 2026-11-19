import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";
import { events } from "./events";
import { families } from "./families";
import { invitations } from "./invitations";

export const RSVP_STATUSES = ["YES", "NO", "MAYBE"] as const;

/**
 * One response per household per event. THE constraint of this product:
 * UNIQUE(event_id, family_id), enforced by the database and present from the
 * first migration.
 *
 * `eventId` is denormalised onto this table on purpose — the constraint has to
 * live where both columns do. Both are NOT NULL: Postgres treats NULLs as
 * distinct, so a nullable `family_id` would permit unlimited duplicates, which
 * is exactly why a general-link guest gets a real (ad-hoc) family row instead of
 * a NULL.
 *
 * Writes go through INSERT ... ON CONFLICT DO UPDATE. Never select-then-write:
 * that loses the race when two people open the same link at once.
 */
export const rsvps = pgTable(
  "rsvps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    familyId: uuid("family_id")
      .notNull()
      .references(() => families.id, { onDelete: "cascade" }),
    invitationId: uuid("invitation_id")
      .notNull()
      .references(() => invitations.id, { onDelete: "cascade" }),
    status: text("status", { enum: RSVP_STATUSES }).notNull(),
    partySize: integer("party_size"),
    message: text("message"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [unique("rsvps_event_family_uq").on(t.eventId, t.familyId)],
);
