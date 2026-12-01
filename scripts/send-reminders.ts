/**
 * The scheduler's entry point for the automatic 72-hour reminder.
 *
 * Run it on a timer — every quarter of an hour is ample, since a reminder is
 * owed from its send instant until the event starts and lateness costs nothing.
 * Running it twice, or twice at once, is safe by design: see the claim rows in
 * `services/reminder-sweep`.
 *
 * **This file is the only place a clock is read.** `new Date()` happens here
 * and is passed in; nothing in the domain or the service reads one, which is
 * what makes every boundary and DST case a plain test. Keep it that way — an
 * hour of DST arithmetic is not worth a hidden `Date.now()`.
 *
 * Exit code is 1 if the sweep itself failed, so a scheduler notices. A refused
 * address is not a failure of the run: it is reported and the run succeeds,
 * because everyone else was reminded.
 */
import { closeDb } from "../src/db/client";
import { sweepReminders } from "../src/services/reminder-sweep";

const now = new Date();

try {
  const report = await sweepReminders({ now });

  console.log(
    `[reminders] swept at ${now.toISOString()}: ` +
      `${report.events.length} event(s), ${report.sent} sent, ${report.skipped} skipped`,
  );
  for (const event of report.events) {
    console.log(
      `[reminders] ${event.eventId} "${event.eventTitle}" ` +
        `cycle ${event.scheduledFor.toISOString()} ${event.outcome}: ` +
        `${event.reminded.length} reminded, ${event.skipped.length} skipped`,
    );
    for (const skip of event.skipped) {
      console.log(
        `[reminders]   skipped ${skip.email ?? skip.name}: ${skip.reason}` +
          (skip.retryable === undefined ? "" : ` (retryable=${skip.retryable})`),
      );
    }
  }
} catch (error) {
  console.error("[reminders] sweep failed", error);
  process.exitCode = 1;
} finally {
  await closeDb();
}
