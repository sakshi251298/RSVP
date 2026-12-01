import { describe, it, expect } from "vitest";
import {
  REMINDER_LEAD_DAYS,
  instantToZonedWallClock,
  reminderDue,
  reminderSendAt,
} from "@/domain/reminder-window";

/**
 * When the 72-hour reminder is owed, judged in the event's own zone.
 *
 * "Seventy-two hours before the start, in the event's time zone" is not the
 * same statement as "the instant 72 hours earlier". Read as a duration the zone
 * would be irrelevant and there would be no DST question at all. Read as the
 * guest reads it — *three days earlier, at the same time of day* — the zone is
 * the whole of it, and on a transition week the gap in real elapsed hours is 71
 * or 73. This module takes the second reading, and the tests below are what
 * pins it down: a 6pm event is reminded at 6pm local, three days before, in
 * every week of the year.
 *
 * `now` and the event are arguments. No clock is read and nothing is mocked, so
 * the boundary and both DST directions are ordinary function calls.
 *
 * Expected instants come from the published US Central offsets (CST = UTC-6,
 * CDT = UTC-5) and Asia/Kolkata (UTC+5:30), not from re-running the
 * implementation's arithmetic.
 */

const chicago = (iso: string) => ({
  startsAt: new Date(iso),
  timezone: "America/Chicago",
});

describe("reminderSendAt — three days earlier at the same local time", () => {
  it("is 72 real hours earlier in a week with no transition", () => {
    // 2026-06-20T18:00 CDT (UTC-5) = 2026-06-20T23:00Z.
    const event = chicago("2026-06-20T23:00:00.000Z");

    const sendAt = reminderSendAt(event)!;

    // 2026-06-17T18:00 CDT = 2026-06-17T23:00Z.
    expect(sendAt.toISOString()).toBe("2026-06-17T23:00:00.000Z");
    expect(event.startsAt.getTime() - sendAt.getTime()).toBe(72 * 3_600_000);
  });

  it("spans only 71 hours across the spring-forward, keeping the local hour", () => {
    // US spring-forward is 2026-03-08. An event at 18:00 CDT on Tuesday the
    // 10th (= 2026-03-10T23:00Z) is reminded at 18:00 CST on Saturday the 7th
    // (= 2026-03-08T00:00Z), which is 71 hours of elapsed time, not 72. The
    // local hour is what the guest was promised; the hour the clocks ate is
    // not owed to anybody.
    const event = chicago("2026-03-10T23:00:00.000Z");

    const sendAt = reminderSendAt(event)!;

    expect(sendAt.toISOString()).toBe("2026-03-08T00:00:00.000Z");
    expect(event.startsAt.getTime() - sendAt.getTime()).toBe(71 * 3_600_000);
  });

  it("spans 73 hours across the fall-back, keeping the local hour", () => {
    // US fall-back is 2026-11-01. An event at 18:00 CST on Tuesday the 3rd
    // (= 2026-11-04T00:00Z) is reminded at 18:00 CDT on Saturday the 31st
    // (= 2026-10-31T23:00Z): 73 elapsed hours.
    const event = chicago("2026-11-04T00:00:00.000Z");

    const sendAt = reminderSendAt(event)!;

    expect(sendAt.toISOString()).toBe("2026-10-31T23:00:00.000Z");
    expect(event.startsAt.getTime() - sendAt.getTime()).toBe(73 * 3_600_000);
  });

  it("holds the local hour in a zone with a half-hour offset and no DST", () => {
    // 2026-03-10T18:00 IST (UTC+5:30) = 2026-03-10T12:30Z.
    const event = { startsAt: new Date("2026-03-10T12:30:00.000Z"), timezone: "Asia/Kolkata" };

    // The US transition that week must not move an Indian event.
    expect(reminderSendAt(event)!.toISOString()).toBe("2026-03-07T12:30:00.000Z");
  });

  it("has nothing to say about an event with no start time", () => {
    expect(reminderSendAt({ startsAt: null, timezone: "America/Chicago" })).toBeNull();
  });

  it("leads by three days", () => {
    expect(REMINDER_LEAD_DAYS).toBe(3);
  });
});

describe("reminderDue — the window opens at the send instant and shuts at the start", () => {
  const event = chicago("2026-06-20T23:00:00.000Z");
  const sendAt = new Date("2026-06-17T23:00:00.000Z");

  it("is not due one millisecond early", () => {
    expect(reminderDue(event, new Date(sendAt.getTime() - 1))).toBe(false);
  });

  it("is due at exactly the send instant", () => {
    expect(reminderDue(event, sendAt)).toBe(true);
  });

  it("stays due while the event is still ahead", () => {
    // A sweep that did not run for two days still owes the reminder: late is
    // worth more to a guest than never.
    expect(reminderDue(event, new Date("2026-06-19T23:00:00.000Z"))).toBe(true);
  });

  it("is due for an event starting sooner than the lead time", () => {
    // The published-inside-the-window case: an event three hours away is past
    // its send instant, so it is owed a reminder now.
    expect(reminderDue(event, new Date("2026-06-20T20:00:00.000Z"))).toBe(true);
  });

  it("is over once the event has started", () => {
    expect(reminderDue(event, event.startsAt)).toBe(false);
    expect(reminderDue(event, new Date("2026-06-21T00:00:00.000Z"))).toBe(false);
  });

  it("is never due for an event with no start time", () => {
    expect(reminderDue({ startsAt: null, timezone: "UTC" }, new Date())).toBe(false);
  });
});

describe("instantToZonedWallClock — the instant as the event's zone reads it", () => {
  it("renders the wall clock in force at that instant", () => {
    expect(
      instantToZonedWallClock(new Date("2026-06-20T23:00:00.000Z"), "America/Chicago"),
    ).toBe("2026-06-20T18:00");
  });

  it("uses the standard offset on the winter side of a transition", () => {
    expect(
      instantToZonedWallClock(new Date("2026-03-08T00:00:00.000Z"), "America/Chicago"),
    ).toBe("2026-03-07T18:00");
  });

  it("renders midnight as 00:00, not 24:00", () => {
    expect(instantToZonedWallClock(new Date("2026-06-20T05:00:00.000Z"), "America/Chicago")).toBe(
      "2026-06-20T00:00",
    );
  });
});
