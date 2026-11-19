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
    // SHA-256 of the general shareable link token — the lookup key, and what the
    // uniqueness constraint guards.
    generalLinkTokenHash: text("general_link_token_hash"),
    /**
     * The plaintext of the same token.
     *
     * KAN-2 planned to store the hash alone. That cannot work here: the host has
     * to copy this link repeatedly to post it (user story 49), and the email
     * fan-out has to embed it in a message, so the plaintext must still be
     * recoverable after the request that created it. Hash-only would force a
     * rotation on every copy, silently killing links already in circulation.
     *
     * Hashing a password protects a secret the person reuses elsewhere. This is
     * a capability URL: anyone who can read this column has already read the
     * guest list the token guards, so hashing it buys nothing. Lookups still go
     * through `general_link_token_hash`, so the unique index keeps doing its job
     * and no query scans plaintext.
     */
    generalLinkToken: text("general_link_token"),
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
