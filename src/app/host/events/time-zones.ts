/**
 * The IANA zone names a host may choose from.
 *
 * Taken from the runtime rather than written down here, because the runtime's
 * list is the one `Intl` will actually accept — a hand-kept list drifts, and a
 * zone in it that this Node does not know would be offered to the host and
 * then refused on submit. The list is long; a `<select>` over it is a browser's
 * own searchable control, works with scripting off, and needs no component.
 *
 * `supportedValuesOf` is sorted already. "UTC" is included because an event
 * genuinely held in no particular zone is a real case (an online gathering),
 * and some runtimes report it as "Etc/UTC" or not at all.
 */
export function timeZoneNames(): readonly string[] {
  const supported = Intl.supportedValuesOf("timeZone");
  return supported.includes("UTC") ? supported : ["UTC", ...supported];
}
