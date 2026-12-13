import { and, asc, eq, gt, isNotNull, isNull, lte, inArray } from "drizzle-orm";
import { getDb } from "@/db/client";
import {
  events,
  families,
  familyMembers,
  invitations,
  rsvpAttendance,
  rsvps,
  users,
  eventReminderSends,
  eventReminders,
} from "@/db/schema";
import { EmailSendError, getEmailSender } from "@/email";
import {
  memberReminderEmail,
  primaryMemberReminderEmail,
} from "@/email/messages";
import type { EmailMessage } from "@/email/port";
import { memberCredentials } from "@/services/member-credentials";
import {
  REMINDER_LEAD_DAYS,
  reminderDue,
  reminderSendAt,
} from "@/domain/reminder-window";

/**
 * The automatic reminder sweep: 72 hours before an event starts, in the
 * event's own zone, everyone who said YES or MAYBE and holds an email hears
 * about it once.
 *
 * **`now` is an argument.** Nothing in this module or the domain module behind
 * it reads a global clock, which is what makes the boundary, both DST
 * directions and the published-inside-the-window case ordinary tests rather
 * than a mocked clock. The only place a real clock is read is the scheduler
 * entry point (`scripts/send-reminders.ts`).
 *
 * **Why the work is a claim and not a query.** A scheduler retries, and a
 * process dies. Both mean this function runs twice over the same cycle, and a
 * reminder sent twice is worse than most bugs because it cannot be taken back.
 * So nothing here asks "has this been sent?" and then sends — that loses the
 * race exactly when it matters. Two rows are *claimed* instead, both before any
 * message leaves:
 *
 *   1. the **cycle** (event, kind, send instant), against
 *      UNIQUE(event_id, kind, scheduled_for). Of two sweeps racing, one gets a
 *      row back and the other is told it is taken.
 *   2. each **address**, against UNIQUE(reminder_id, email), immediately before
 *      that message is handed to the port.
 *
 * A completed cycle is never re-entered. An incomplete one — a process killed
 * mid-sweep — is resumed, and the per-address rows are what stop the forty
 * households who already heard from hearing again.
 *
 * **The race this cannot close**, because no design can: the gap between the
 * provider accepting a message and `sent_at` being written. A crash inside that
 * gap leaves a row that says "claimed, outcome unknown". This resolves it in
 * favour of delivery — the resume sends it — so the one reachable duplicate is
 * a single repeated reminder after a crash in a window the width of one API
 * call. The alternative resolution loses reminders altogether, which is worse
 * for a feature whose entire purpose is reaching people.
 */

export type ReminderSkipReason =
  | "NO_EMAIL"
  | "SEND_FAILED"
  | "ALREADY_SENT"
  /** The household's answer is no longer YES or MAYBE. */
  | "RSVP_CHANGED"
  /**
   * This person said no, in a household that is still coming. Reminding
   * somebody who declined that they declined is noise, and since KAN-44 a
   * household's yes no longer implies everybody in it is coming.
   */
  | "MEMBER_DECLINED"
  /**
   * This person has an address but no credential, so there is no link to send
   * them. It means they joined the household after the invitation went out:
   * credentials are issued on invite, and the host re-sending the invitation is
   * what gives them one. Distinct from NO_EMAIL because the host's remedy is
   * different — they need to re-send, not to go and ask for an address.
   */
  | "NO_CREDENTIAL"
  /** The host withdrew the household's invitation. */
  | "REVOKED";

/** The answers a reminder is owed to. NO is not reminded; silence is not either. */
const REMINDED_STATUSES = ["YES", "MAYBE"] as const;

/**
 * Which scope of credential the message carried. Everybody in a household gets
 * one now; the main member's reaches the whole household.
 */
export type ReminderLink = "RESPONSE_HOUSEHOLD" | "RESPONSE_SELF";

export interface RemindedRecipient {
  familyId: string;
  name: string;
  email: string;
  link: ReminderLink;
}

export interface SkippedReminder {
  familyId: string;
  name: string;
  reason: ReminderSkipReason;
  email?: string;
  /** For SEND_FAILED: whether a later sweep will try this address again. */
  retryable?: boolean;
}

export type ReminderOutcome = "SENT" | "RESUMED" | "CANCELLED";

export interface EventReminderReport {
  eventId: string;
  eventTitle: string;
  /** The cycle's send instant — 72 hours before the start, in the event's zone. */
  scheduledFor: Date;
  outcome: ReminderOutcome;
  reminded: RemindedRecipient[];
  skipped: SkippedReminder[];
}

export interface ReminderSweepReport {
  events: EventReminderReport[];
  /** Messages the port accepted. */
  sent: number;
  /** Recipients not reached, for whatever reason. */
  skipped: number;
}

export interface SweepOptions {
  /** The instant the sweep is running at. Never read from a clock in here. */
  now: Date;
}

const normalise = (email: string) => email.trim().toLowerCase();

/**
 * Events that could plausibly be due, as a coarse SQL filter.
 *
 * The exact decision is `reminderDue`, which needs the zone's rules and
 * therefore cannot be a SQL predicate. This narrows the scan to events starting
 * within a day more than the lead time — wide enough to cover every zone offset
 * and both DST directions, narrow enough that the sweep does not read the whole
 * events table. Status, soft-delete and "already started" are filtered here
 * because they are plain column comparisons.
 */
async function dueEvents(now: Date) {
  const horizon = new Date(now.getTime() + (REMINDER_LEAD_DAYS + 2) * 86_400_000);

  const candidates = await getDb()
    .select({
      id: events.id,
      title: events.title,
      hostId: events.hostId,
      startsAt: events.startsAt,
      timezone: events.timezone,
      location: events.location,
    })
    .from(events)
    .where(
      and(
        eq(events.status, "PUBLISHED"),
        isNull(events.deletedAt),
        isNotNull(events.startsAt),
        gt(events.startsAt, now),
        lte(events.startsAt, horizon),
      ),
    )
    .orderBy(asc(events.startsAt), asc(events.id));

  return candidates.filter((event) =>
    reminderDue({ startsAt: event.startsAt, timezone: event.timezone }, now),
  );
}

interface Recipient {
  familyId: string;
  householdName: string;
  name: string;
  email: string;
  link: ReminderLink;
  message: EmailMessage;
}

/**
 * Everyone this event owes a reminder to, with the message each is to get.
 *
 * Built from the answers, not from the invitations: a household that never
 * replied is not reminded, and a revoked invitation is absent from the join, so
 * an un-invited household cannot be mailed a link that no longer works.
 */
async function recipientsFor(
  event: { id: string; title: string; startsAt: Date | null; timezone: string; location: string | null },
  hostName: string | null,
): Promise<{ recipients: Recipient[]; skipped: SkippedReminder[] }> {
  const db = getDb();

  const households = await db
    .select({
      familyId: families.id,
      householdName: families.name,
      invitationId: invitations.id,
      status: rsvps.status,
    })
    .from(rsvps)
    .innerJoin(invitations, eq(invitations.id, rsvps.invitationId))
    .innerJoin(families, eq(families.id, rsvps.familyId))
    .where(
      and(
        eq(rsvps.eventId, event.id),
        inArray(rsvps.status, [...REMINDED_STATUSES]),
        isNull(invitations.revokedAt),
      ),
    )
    .orderBy(asc(families.name), asc(families.id));

  const recipients: Recipient[] = [];
  const skipped: SkippedReminder[] = [];
  if (households.length === 0) return { recipients, skipped };

  /**
   * Each member with their own answer, which since KAN-44 need not be the
   * household's: a household that is coming can contain somebody who is not.
   */
  const members = await db
    .select({
      familyId: familyMembers.familyId,
      id: familyMembers.id,
      name: familyMembers.name,
      email: familyMembers.email,
      ownStatus: rsvpAttendance.status,
    })
    .from(familyMembers)
    .leftJoin(
      rsvpAttendance,
      and(
        eq(rsvpAttendance.familyMemberId, familyMembers.id),
        eq(rsvpAttendance.eventId, event.id),
      ),
    )
    .where(
      and(
        inArray(
          familyMembers.familyId,
          households.map((h) => h.familyId),
        ),
        eq(familyMembers.isActive, true),
      ),
    )
    .orderBy(asc(familyMembers.createdAt), asc(familyMembers.id));

  for (const household of households) {
    const context = {
      eventTitle: event.title,
      hostName,
      householdName: household.householdName,
      startsAt: event.startsAt!,
      timezone: event.timezone,
      location: event.location,
      status: household.status as "YES" | "MAYBE",
    };

    /**
     * Each member's own credential, so the reminder carries the link that can
     * change *their* answer. The host's address is not read here at all: they
     * hold nothing that answers.
     */
    const credentials = new Map(
      (await memberCredentials(household.invitationId)).map((c) => [c.memberId, c]),
    );

    // One message per address, never per row: two members sharing a mailbox is
    // one inbox to write to.
    const seen = new Set<string>();
    const add = (recipient: Recipient) => {
      if (seen.has(normalise(recipient.email))) return;
      seen.add(normalise(recipient.email));
      recipients.push(recipient);
    };

    for (const member of members.filter((m) => m.familyId === household.familyId)) {
      const email = member.email?.trim();
      if (!email) {
        // Reported, never dropped: the host can go and ask for an address.
        skipped.push({
          familyId: household.familyId,
          name: member.name,
          reason: "NO_EMAIL",
        });
        continue;
      }
      if (member.ownStatus === "NO") {
        // The household is coming and this person is not. Said, not dropped,
        // so the host can see that the gap between the two is deliberate.
        skipped.push({
          familyId: household.familyId,
          name: member.name,
          email: normalise(email),
          reason: "MEMBER_DECLINED",
        });
        continue;
      }
      const credential = credentials.get(member.id);
      if (!credential) {
        skipped.push({
          familyId: household.familyId,
          name: member.name,
          email: normalise(email),
          reason: "NO_CREDENTIAL",
        });
        continue;
      }

      const ownStatus = (member.ownStatus ?? null) as "YES" | "MAYBE" | null;
      add({
        familyId: household.familyId,
        householdName: household.householdName,
        name: member.name,
        email: normalise(email),
        link: credential.isPrimary ? "RESPONSE_HOUSEHOLD" : "RESPONSE_SELF",
        message: (credential.isPrimary
          ? primaryMemberReminderEmail
          : memberReminderEmail)(normalise(email), credential.responseToken, {
          ...context,
          recipientName: member.name,
          ownStatus,
        }),
      });
    }

    // A household nobody can be written to at all — an ad-hoc household from
    // the general link has no owner account and no members. Said once, for the
    // household, rather than silently.
    const reachable = recipients.some((r) => r.familyId === household.familyId);
    const alreadyReported = skipped.some((s) => s.familyId === household.familyId);
    if (!reachable && !alreadyReported) {
      skipped.push({
        familyId: household.familyId,
        name: household.householdName,
        reason: "NO_EMAIL",
      });
    }
  }

  return { recipients, skipped };
}

/**
 * Is this household still owed a reminder, as of this instant?
 *
 * Read immediately before each message, not once at the top of the sweep. The
 * spec calls this out and it is not hypothetical: a sweep over a large event
 * takes as long as the provider takes, and an answer changed to NO — or the
 * event cancelled — in the middle of it must take effect for everyone not yet
 * written to. One extra read per message is cheap next to a send.
 */
async function stillEligible(
  eventId: string,
  familyId: string,
): Promise<{
  event: "LIVE" | "GONE";
  household: "ELIGIBLE" | "CHANGED" | "REVOKED";
}> {
  const [row] = await getDb()
    .select({
      status: events.status,
      deletedAt: events.deletedAt,
      rsvpStatus: rsvps.status,
      revokedAt: invitations.revokedAt,
    })
    .from(events)
    .leftJoin(rsvps, and(eq(rsvps.eventId, events.id), eq(rsvps.familyId, familyId)))
    .leftJoin(
      invitations,
      and(eq(invitations.eventId, events.id), eq(invitations.familyId, familyId)),
    )
    .where(eq(events.id, eventId))
    .limit(1);

  if (!row || row.status !== "PUBLISHED" || row.deletedAt !== null) {
    return { event: "GONE", household: "CHANGED" };
  }
  // Un-invited while the sweep was running. The link in the message would be
  // dead on arrival, which is worse than no message at all.
  if (row.revokedAt !== null) return { event: "LIVE", household: "REVOKED" };

  const eligible =
    row.rsvpStatus !== null &&
    (REMINDED_STATUSES as readonly string[]).includes(row.rsvpStatus);
  return { event: "LIVE", household: eligible ? "ELIGIBLE" : "CHANGED" };
}

/**
 * Run the sweep.
 *
 * Returns what happened rather than throwing on a refused address: the sweep is
 * unattended, and one bad mailbox must not cost every household after it in the
 * loop its reminder — the same reasoning that made the invitation fan-out
 * report a failed send instead of raising.
 *
 * A throw that is *not* an `EmailSendError` is a different thing and is allowed
 * to propagate: the port's contract for "this message was refused" is that
 * error, so anything else is a fault in this process rather than news about one
 * recipient, and a scheduler needs to hear about it. The claim rows written
 * before each send are what make that safe to do.
 */
export async function sweepReminders(options: SweepOptions): Promise<ReminderSweepReport> {
  const { now } = options;
  const db = getDb();
  const reports: EventReminderReport[] = [];

  for (const event of await dueEvents(now)) {
    const scheduledFor = reminderSendAt({
      startsAt: event.startsAt,
      timezone: event.timezone,
    })!;

    const [host] = await db
      .select({ displayName: users.displayName })
      .from(users)
      .where(eq(users.id, event.hostId))
      .limit(1);

    const { recipients, skipped } = await recipientsFor(event, host?.displayName ?? null);

    /**
     * Nobody to write to — nobody has answered yes or maybe yet, or no answer
     * carries an address. The cycle is deliberately **not** claimed, so this is
     * not recorded as done: a household that answers tomorrow, still inside the
     * window, gets its reminder from a later sweep. Claiming here would close
     * the cycle against the one household most worth reminding.
     */
    if (recipients.length === 0) continue;

    // Claim the cycle. ON CONFLICT DO NOTHING rather than a read: two sweeps
    // firing together must not both decide it is theirs.
    const [claimed] = await db
      .insert(eventReminders)
      .values({ eventId: event.id, kind: "AUTO_72H", scheduledFor })
      .onConflictDoNothing()
      .returning();

    let reminder = claimed;
    let outcome: ReminderOutcome = "SENT";

    if (!reminder) {
      const [existing] = await db
        .select()
        .from(eventReminders)
        .where(
          and(
            eq(eventReminders.eventId, event.id),
            eq(eventReminders.kind, "AUTO_72H"),
            eq(eventReminders.scheduledFor, scheduledFor),
          ),
        )
        .limit(1);
      // Finished: the scheduler is retrying work that is done. Nothing to say.
      if (!existing || existing.completedAt !== null) continue;
      // Claimed but unfinished — a sweep died in the middle of it, or one is
      // running right now. Either way the per-address claims below decide who
      // still needs a message, so resuming cannot duplicate a known send.
      reminder = existing;
      outcome = "RESUMED";
    }

    const reminded: RemindedRecipient[] = [];
    const changedHouseholds = new Set<string>();
    const sender = getEmailSender();
    let retryableFailure = false;

    for (const recipient of recipients) {
      if (changedHouseholds.has(recipient.familyId)) continue;

      const check = await stillEligible(event.id, recipient.familyId);
      if (check.event === "GONE") {
        // Cancelled or deleted mid-sweep: stop writing to anyone. The cycle is
        // left incomplete on purpose, so an un-cancelled event still owes the
        // households that were never reached.
        outcome = "CANCELLED";
        break;
      }
      if (check.household !== "ELIGIBLE") {
        // Said once for the household, not once per member of it.
        changedHouseholds.add(recipient.familyId);
        skipped.push({
          familyId: recipient.familyId,
          name: recipient.householdName,
          reason: check.household === "REVOKED" ? "REVOKED" : "RSVP_CHANGED",
        });
        continue;
      }

      // Claim the address before the message leaves. What survives a crash is
      // therefore "claimed, unknown", never "sent, unrecorded".
      const [addressClaim] = await db
        .insert(eventReminderSends)
        .values({
          reminderId: reminder.id,
          familyId: recipient.familyId,
          email: recipient.email,
        })
        .onConflictDoNothing()
        .returning();

      let claimId = addressClaim?.id;
      if (!addressClaim) {
        const [existing] = await db
          .select()
          .from(eventReminderSends)
          .where(
            and(
              eq(eventReminderSends.reminderId, reminder.id),
              eq(eventReminderSends.email, recipient.email),
            ),
          )
          .limit(1);
        if (!existing) continue;
        // Known delivered — the only unambiguous case, and never repeated.
        if (existing.sentAt !== null) {
          skipped.push({
            familyId: recipient.familyId,
            name: recipient.name,
            email: recipient.email,
            reason: "ALREADY_SENT",
          });
          continue;
        }
        // A refusal the provider said would never succeed. Retrying it would
        // fail identically for as long as the address exists.
        if (existing.failedAt !== null && existing.failureRetryable === false) continue;
        claimId = existing.id;
      }

      try {
        await sender.send(recipient.message);
      } catch (error) {
        if (!(error instanceof EmailSendError)) throw error;
        await db
          .update(eventReminderSends)
          .set({ failedAt: now, failureRetryable: error.retryable })
          .where(eq(eventReminderSends.id, claimId!));
        if (error.retryable) retryableFailure = true;
        skipped.push({
          familyId: recipient.familyId,
          name: recipient.name,
          email: recipient.email,
          reason: "SEND_FAILED",
          retryable: error.retryable,
        });
        continue;
      }

      await db
        .update(eventReminderSends)
        .set({ sentAt: now, failedAt: null, failureRetryable: null })
        .where(eq(eventReminderSends.id, claimId!));
      reminded.push({
        familyId: recipient.familyId,
        name: recipient.name,
        email: recipient.email,
        link: recipient.link,
      });
    }

    /**
     * Close the cycle only when there is nothing left worth trying. A
     * retryable refusal — a provider outage mid-sweep — leaves it open so the
     * next sweep comes back for exactly those addresses; a completed cycle is
     * never re-entered, which is what makes the scheduler's retries free.
     */
    if (outcome !== "CANCELLED" && !retryableFailure) {
      await db
        .update(eventReminders)
        .set({ completedAt: now })
        .where(eq(eventReminders.id, reminder.id));
    }

    reports.push({
      eventId: event.id,
      eventTitle: event.title,
      scheduledFor,
      outcome,
      reminded,
      skipped,
    });
  }

  return {
    events: reports,
    sent: reports.reduce((total, r) => total + r.reminded.length, 0),
    skipped: reports.reduce((total, r) => total + r.skipped.length, 0),
  };
}
