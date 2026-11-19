/**
 * The event's time zone is load-bearing: the RSVP deadline is judged in it, not
 * in the server's zone (KAN-5 depends on that). A typo stored here would make
 * every later deadline comparison quietly wrong, so the name is validated at
 * the only moment it is cheap to reject — when the event is created.
 *
 * Pure, so it is testable without a database and reusable by the deadline logic.
 */
export function isValidTimeZone(name: string): boolean {
  if (!name || name.trim() !== name) return false;

  /**
   * `Intl` alone is not strict enough (verified on Node 22, not assumed): it
   * accepts legacy abbreviations such as "CST" and fixed offsets such as
   * "+05:30". Both are wrong for this field. An abbreviation is ambiguous —
   * "CST" is US Central and also China Standard — and a fixed offset carries no
   * DST rules, so a deadline set in one would drift by an hour twice a year.
   *
   * Requiring an "Area/Location" name (plus "UTC", which is well defined and
   * has no slash) keeps the stored value to zones that carry real rules.
   */
  if (name !== "UTC" && !name.includes("/")) return false;

  try {
    // Throws RangeError for a name the runtime's ICU data does not know.
    new Intl.DateTimeFormat("en-US", { timeZone: name });
    return true;
  } catch {
    return false;
  }
}
