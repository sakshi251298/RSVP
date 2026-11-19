import { describe, it, expect } from "vitest";
import {
  deadlinePassed,
  zonedWallClockToInstant,
  formatInTimeZone,
} from "@/domain/deadline";

/**
 * The deadline is the one rule in this feature whose correctness depends on a
 * time zone that is neither the guest's nor the server's. A host in Chicago
 * who closes RSVPs at 9am means 9am in Chicago — and on the Sunday the clocks
 * move, that is a different number of hours from UTC than it was the day
 * before.
 *
 * `now` is a parameter everywhere below. Nothing here reads a global clock and
 * nothing is mocked, so these are ordinary pure-function tests: the boundary
 * and the DST transition are just arguments.
 *
 * Expected instants are taken from the published UTC offsets for US Central
 * (CST = UTC-6, CDT = UTC-5) and US Eastern (EST = UTC-5), not recomputed the
 * way the implementation computes them.
 */
describe("zonedWallClockToInstant — a wall clock in the event's zone is an instant", () => {
  it("resolves a winter wall clock at the zone's standard offset", () => {
    // 2026-03-07 is before the US spring-forward: Chicago is CST, UTC-6.
    expect(
      zonedWallClockToInstant("2026-03-07T23:59", "America/Chicago").toISOString(),
    ).toBe("2026-03-08T05:59:00.000Z");
  });

  it("resolves a summer wall clock at the zone's daylight offset", () => {
    // 2026-03-08 is after the transition: Chicago is CDT, UTC-5. The same
    // wall-clock string one day later is NOT 24 hours later in UTC.
    expect(
      zonedWallClockToInstant("2026-03-08T23:59", "America/Chicago").toISOString(),
    ).toBe("2026-03-09T04:59:00.000Z");
  });

  it("follows the fall-back transition in the same way", () => {
    // 2026-11-01: clocks go back at 02:00 CDT. 00:30 is still CDT (UTC-5),
    // 02:30 is already CST (UTC-6).
    expect(
      zonedWallClockToInstant("2026-11-01T00:30", "America/Chicago").toISOString(),
    ).toBe("2026-11-01T05:30:00.000Z");
    expect(
      zonedWallClockToInstant("2026-11-01T02:30", "America/Chicago").toISOString(),
    ).toBe("2026-11-01T08:30:00.000Z");
  });

  it("gives the same wall clock in two zones two different instants", () => {
    const chicago = zonedWallClockToInstant("2026-06-01T18:00", "America/Chicago");
    const newYork = zonedWallClockToInstant("2026-06-01T18:00", "America/New_York");
    expect(chicago.getTime() - newYork.getTime()).toBe(60 * 60 * 1000);
  });
});

describe("deadlinePassed — judged in the event's zone, never the server's", () => {
  const chicagoEvent = { rsvpDeadline: null as Date | null, timezone: "America/Chicago" };

  it("is open before the deadline and closed after it", () => {
    const rsvpDeadline = zonedWallClockToInstant("2026-06-01T17:00", "America/Chicago");
    const event = { ...chicagoEvent, rsvpDeadline };

    expect(deadlinePassed(event, new Date(rsvpDeadline.getTime() - 1))).toBe(false);
    expect(deadlinePassed(event, new Date(rsvpDeadline.getTime() + 1))).toBe(true);
  });

  // "Current time before the RSVP deadline" — at exactly the deadline the
  // current time is not before it, so the moment itself is closed. Stated
  // explicitly because it is the case a guest hits at 17:00:00 sharp.
  it("treats the exact deadline instant as closed", () => {
    const rsvpDeadline = zonedWallClockToInstant("2026-06-01T17:00", "America/Chicago");
    expect(deadlinePassed({ ...chicagoEvent, rsvpDeadline }, rsvpDeadline)).toBe(true);
  });

  /**
   * The case a fixed UTC offset gets wrong. A 09:00 Chicago deadline on the
   * morning the clocks spring forward is 14:00Z, not 15:00Z. An implementation
   * that pinned Chicago to UTC-6 would still be accepting answers at 14:30Z.
   */
  it("uses the offset in force on the day, across a spring-forward transition", () => {
    const rsvpDeadline = zonedWallClockToInstant("2026-03-08T09:00", "America/Chicago");
    expect(rsvpDeadline.toISOString()).toBe("2026-03-08T14:00:00.000Z");

    const event = { ...chicagoEvent, rsvpDeadline };
    expect(deadlinePassed(event, new Date("2026-03-08T13:59:59Z"))).toBe(false);
    expect(deadlinePassed(event, new Date("2026-03-08T14:30:00Z"))).toBe(true);
  });

  it("closes one event and not another at the same instant, when their zones differ", () => {
    const now = new Date("2026-06-01T22:30:00Z");
    const chicago = {
      timezone: "America/Chicago",
      rsvpDeadline: zonedWallClockToInstant("2026-06-01T18:00", "America/Chicago"),
    };
    const newYork = {
      timezone: "America/New_York",
      rsvpDeadline: zonedWallClockToInstant("2026-06-01T18:00", "America/New_York"),
    };

    // 22:30Z is 17:30 in Chicago (open) and 18:30 in New York (closed).
    expect(deadlinePassed(chicago, now)).toBe(false);
    expect(deadlinePassed(newYork, now)).toBe(true);
  });

  it("never closes an event that has no deadline", () => {
    expect(
      deadlinePassed({ ...chicagoEvent, rsvpDeadline: null }, new Date("2099-01-01T00:00:00Z")),
    ).toBe(false);
  });
});

describe("formatInTimeZone — what the guest reads on the page", () => {
  it("renders an instant as the event's local wall clock", () => {
    const instant = new Date("2026-06-01T23:00:00Z");
    expect(formatInTimeZone(instant, "America/Chicago")).toContain("6:00");
    expect(formatInTimeZone(instant, "America/New_York")).toContain("7:00");
  });
});
