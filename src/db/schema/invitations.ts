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

export const INVITATION_SOURCES = ["HOST", "GENERAL_LINK"] as const;

/**
 * Joins an event to a household and holds the delivery record. Created when a
 * host invites a known family, or lazily when a guest arrives through the
 * general link and submits.
 *
 * The invitation token admits the bearer to *view* the event — every member of
 * the household holds it. It is deliberately not the credential that authorizes
 * a response; that is `rsvp_tokens`.
 *
 * UNIQUE(event_id, family_id) keeps the household the unit of invitation, which
 * also makes the lazy ad-hoc path an upsert rather than a read-then-write.
 */
export const invitations = pgTable(
  "invitations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    familyId: uuid("family_id")
      .notNull()
      .references(() => families.id, { onDelete: "cascade" }),
    // SHA-256 of the household's view link token — the lookup key.
    tokenHash: text("token_hash").notNull(),
    // Which generation of this household's view link is current. The token is
    // never stored: it is derived from ("invitation", id, version) under
    // TOKEN_SECRET, so the host can re-copy and re-send it without rotation,
    // and a database dump without the secret yields no working link. Bump this
    // and rewrite `token_hash` to rotate.
    tokenVersion: integer("token_version").notNull().default(1),
    source: text("source", { enum: INVITATION_SOURCES })
      .notNull()
      .default("HOST"),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    lastSentAt: timestamp("last_sent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    unique("invitations_token_hash_uq").on(t.tokenHash),
    unique("invitations_event_family_uq").on(t.eventId, t.familyId),
  ],
);
