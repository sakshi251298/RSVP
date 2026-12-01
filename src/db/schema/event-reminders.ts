import { pgTable, uuid, text, timestamp, boolean, unique } from "drizzle-orm/pg-core";
import { events } from "./events";
import { families } from "./families";

export const REMINDER_KINDS = ["AUTO_72H"] as const;

/**
 * One row per reminder *cycle*: this event, this kind of reminder, this send
 * instant. It is the record that makes the sweep idempotent, and it is written
 * **before** any message leaves.
 *
 * UNIQUE(event_id, kind, scheduled_for) is the whole mechanism. A sweep claims
 * the cycle with INSERT ... ON CONFLICT DO NOTHING: exactly one of two
 * concurrent sweeps — or of a sweep and the scheduler's retry of it — gets a
 * row back, and the other is told the cycle is taken and sends nothing. Never
 * select-then-insert, which loses that race precisely when the scheduler fires
 * twice.
 *
 * `scheduled_for` is in the key rather than being a plain log column so the
 * identity of a cycle survives the host moving the event: a new start time is a
 * new send instant and therefore a new cycle, which may legitimately be sent.
 *
 * `completed_at` separates "a sweep is working on this" from "this cycle is
 * finished". A process that dies mid-cycle leaves the row claimed and
 * incomplete, and the next sweep resumes it rather than either re-sending
 * everything or abandoning the guests it had not reached yet.
 */
export const eventReminders = pgTable(
  "event_reminders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => events.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: REMINDER_KINDS }).notNull().default("AUTO_72H"),
    /** The instant this cycle was due — 72 hours before start, in the event's zone. */
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }).notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [unique("event_reminders_cycle_uq").on(t.eventId, t.kind, t.scheduledFor)],
);

/**
 * One row per address a cycle has claimed. Also written before the send.
 *
 * The cycle claim alone would be enough to stop the scheduler double-sending a
 * *completed* cycle, but not to make a crash in the middle of one safe: on
 * resume the sweep has to know which of forty households already heard. So the
 * claim is per address, UNIQUE(reminder_id, email), and taken immediately
 * before the message is handed to the port.
 *
 * The consequence is deliberate and worth saying out loud: the order
 * (claim, then send) makes the failure mode a reminder that was claimed and
 * never sent, not one sent twice. Nothing can close that window — it is the
 * ordinary two-systems commit problem, and at-most-once is the right side of it
 * for mail nobody can un-send.
 *
 * `email` is stored normalised (trimmed, lower-cased) because that is what the
 * uniqueness is about: the same address written two ways is one recipient, and
 * a household member who is also the owner must not be reminded twice.
 */
export const eventReminderSends = pgTable(
  "event_reminder_sends",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reminderId: uuid("reminder_id")
      .notNull()
      .references(() => eventReminders.id, { onDelete: "cascade" }),
    /** Which household this address was reminded on behalf of. */
    familyId: uuid("family_id")
      .notNull()
      .references(() => families.id, { onDelete: "cascade" }),
    email: text("email").notNull(),
    claimedAt: timestamp("claimed_at", { withTimezone: true }).notNull().defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    failedAt: timestamp("failed_at", { withTimezone: true }),
    /** What the adapter said about the refusal: whether trying again could help. */
    failureRetryable: boolean("failure_retryable"),
  },
  (t) => [unique("event_reminder_sends_email_uq").on(t.reminderId, t.email)],
);
