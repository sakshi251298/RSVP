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
 * Which of the two answer shapes this household's record is, stated rather than
 * inferred.
 *
 *   - `PER_MEMBER` — a household the host listed. Its people are known, each one
 *     has their own row in `rsvp_attendance`, and `party_size` here is NULL and
 *     means nothing. The headcount is counted from the members.
 *   - `PARTY_SIZE` — a guest nobody listed, arriving on the event's general
 *     link. They have no members to attend, so they say how many they bring and
 *     `party_size` is the authority. Unchanged from before KAN-44.
 *
 * It is a column, and not read off `families.is_ad_hoc` or guessed from a null
 * `party_size`, because "how this household answers" is a fact about the answer
 * and every reader needs it: a null party size would otherwise be
 * indistinguishable from a MAYBE that declined to give a number, which is the
 * exact conflation that made the old model wrong.
 */
export const ANSWER_SHAPES = ["PER_MEMBER", "PARTY_SIZE"] as const;

/**
 * One response per household per event. THE constraint of this product:
 * UNIQUE(event_id, family_id), enforced by the database and present from the
 * first migration.
 *
 * Since KAN-44 this row is the **envelope**, not the answer. The answer is per
 * person, in `rsvp_attendance`; what lives here is the household's message to
 * the host, the invitation it came in on, when it last changed, and — for an
 * unlisted guest only — the party size they typed.
 *
 * The constraint stays, and matters as much as it ever did: it is what stops a
 * household having two records, and the row is also where two members answering
 * at the same instant serialise, because the upsert below takes its row lock
 * before either of them touches a member's state.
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
    /**
     * The household's state as one word, for the host's list and for the
     * reminder sweep's `WHERE`. For a `PER_MEMBER` household it is **derived**
     * from its members on every write — anyone YES makes the household YES,
     * else anyone MAYBE makes it MAYBE, else NO — and is never the authority
     * for a headcount. For a `PARTY_SIZE` household it is what the guest said.
     */
    status: text("status", { enum: RSVP_STATUSES }).notNull(),
    answerShape: text("answer_shape", { enum: ANSWER_SHAPES })
      .notNull()
      .default("PARTY_SIZE"),
    /** Authoritative only when `answer_shape` is `PARTY_SIZE`; NULL otherwise. */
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
