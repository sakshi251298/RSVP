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
    /**
     * The host's accent colour for this event, as `#rrggbb`, or null for the
     * app's own accent.
     *
     * The requirements have listed a per-event theme colour from the start and
     * the column never existed, so `useEventTheme` (KAN-19) and the invitation
     * page (KAN-20) were both written against a field that was always null.
     * KAN-23 adds it.
     *
     * Normalised on the way in and parsed again on the way out: `theme_color`
     * carries no check constraint because `src/lib/event-theme.ts` matches a
     * whitelist and yields no accent for anything else. That is the guarantee
     * that matters — the value lands inside a `style` attribute, where a CSS
     * custom property is a hole in React's escaping — and a constraint here
     * would be a second, weaker copy of it.
     */
    themeColor: text("theme_color"),
    status: text("status", { enum: EVENT_STATUSES }).notNull().default("DRAFT"),
    // SHA-256 of the general shareable link token — the lookup key, and what the
    // uniqueness constraint guards.
    generalLinkTokenHash: text("general_link_token_hash"),
    /**
     * Which generation of the general link is current.
     *
     * The token itself is never stored. The host still has to copy this link
     * repeatedly to post it (user story 49) and the email fan-out has to embed
     * it, so it must be recoverable after the request that created it — but
     * plaintext at rest hands a database leak a working link into every event.
     * It is instead derived on demand from ("event-general", id, version) under
     * TOKEN_SECRET; see `lib/tokens`. Bumping this column and rewriting the hash
     * rotates the link and kills the old one.
     */
    generalLinkTokenVersion: integer("general_link_token_version")
      .notNull()
      .default(1),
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
