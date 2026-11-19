import { describe, it, expect } from "vitest";
import { isValidTimeZone } from "@/domain/timezone";

/**
 * Pure, so it is tested here rather than through HTTP. It matters because the
 * RSVP deadline is judged in the event's zone: a name accepted here and wrong
 * would make every later deadline comparison quietly wrong.
 */
describe("isValidTimeZone", () => {
  it("accepts IANA zone names", () => {
    for (const zone of ["UTC", "America/Chicago", "Asia/Kolkata", "Europe/London"]) {
      expect(isValidTimeZone(zone)).toBe(true);
    }
  });

  it("rejects names the runtime does not know", () => {
    for (const zone of ["Mars/Olympus_Mons", "America/Chicagoo", "Chicago"]) {
      expect(isValidTimeZone(zone)).toBe(false);
    }
  });

  it("rejects an abbreviation or offset standing in for a zone", () => {
    // "CST" is ambiguous and "+05:30" carries no DST rules — neither can date
    // a deadline correctly.
    expect(isValidTimeZone("CST")).toBe(false);
    expect(isValidTimeZone("+05:30")).toBe(false);
  });

  it("rejects empty and padded input", () => {
    expect(isValidTimeZone("")).toBe(false);
    expect(isValidTimeZone(" UTC ")).toBe(false);
  });
});
