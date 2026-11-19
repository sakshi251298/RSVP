import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";
import { users } from "./users";

export const EVENT_STATUSES = ["DRAFT", "PUBLISHED", "CANCELLED"] as const;

/**
 * Events are consumed, not authored, by this spec: KAN-2 ships the table so test
 * factories can insert rows, and KAN-4 builds the authoring side on top.
 *
 * `timezone` is an IANA name and is the zone the RSVP deadline is evaluated in —
 * never the server's. `deletedAt` is here because the spec recommends soft
 * delete: hard-deleting an event would cascade into invitations and RSVPs and
 * destroy the audit trail.
 */
export const events = pgTable(
  "events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    hostId: uuid("host_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description"),
    flyerUrl: text("flyer_url"),
    location: text("location"),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    timezone: text("timezone").notNull().default("UTC"),
    rsvpDeadline: timestamp("rsvp_deadline", { withTimezone: true }),
    maxPartySize: integer("max_party_size"),
    status: text("status", { enum: EVENT_STATUSES }).notNull().default("DRAFT"),
    // SHA-256 of the general shareable link token; the plaintext is never stored.
    generalLinkTokenHash: text("general_link_token_hash"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [unique("events_general_link_token_hash_uq").on(t.generalLinkTokenHash)],
);
