import { randomUUID } from "node:crypto";
import type { QuickInviteOutcome } from "@/services/invite-by-email";

/**
 * What the host is told after typing addresses into the quick-add box, and how
 * it survives the redirect.
 *
 * ## Why this is not in the query string
 *
 * Every other outcome on this screen rides in the URL — `?sent=3`,
 * `?revoked=1`, `?error=cancelled` — and `inviteFamiliesAction` says in so
 * many words why it sends only a count: "a relative's name has no business in
 * browser history, a referrer or an access log". This report is made of email
 * addresses, which is the same fact about somebody with their mailbox attached.
 * Counts alone will not do either: the ticket's whole point is that a host who
 * is not told *which* address matched an existing household thinks the invite
 * failed, and a host told "1 was rejected" out of ten pasted lines cannot find
 * the typo.
 *
 * So the report goes in a cookie, which is `HttpOnly` — script on the page
 * cannot read it, which a query string can never claim — `SameSite=Lax`, and
 * scoped to `/host`. It lives two minutes: long enough to be read by the page
 * the redirect lands on, short enough that it is gone before it is stale.
 *
 * ## Why it holds ids rather than names
 *
 * A cookie has about 4 KB, and twenty household names at 200 characters each
 * does not fit. Family ids do, they are opaque, and every household in this
 * report is on the event's guest list by definition — created, matched or
 * already there — so the page resolves them against the list it has already
 * loaded. Nothing is stored that the page could not read anyway.
 *
 * The rejected entries are the exception: nothing was created for them, so
 * there is no id and the text the host typed is the only thing that identifies
 * them. That is what they are for.
 *
 * ## Why the nonce
 *
 * A cookie outlives the response that set it, so without something tying the
 * two together the report would reappear on the next visit to this screen. The
 * action redirects to `?report=<nonce>` and the page shows the report only when
 * the cookie's nonce and event match the URL it was reached by. Reloading that
 * exact URL within the two minutes shows it again, which is how `?sent=` and
 * `?revoked=` already behave.
 */

export const REPORT_COOKIE = "rsvp_invite_report";

export const REPORT_MAX_AGE_SECONDS = 120;

/** Enough to recognise a typo, short enough that twenty of them fit. */
const MAX_REJECTED_LENGTH = 64;

export interface QuickAddReport {
  nonce: string;
  eventId: string;
  /** Households that did not exist before this submission. */
  created: string[];
  /** Households the address was already a member of. */
  matched: string[];
  /** Households already on this event's guest list; nothing was sent. */
  alreadyInvited: string[];
  /** How many addresses appeared more than once in the one paste. */
  repeated: number;
  /** Entries that are not email addresses, as the host typed them. */
  rejected: string[];
}

/** True when there is nothing to say, so the page draws nothing. */
export function isEmptyReport(report: QuickAddReport): boolean {
  return (
    report.created.length === 0 &&
    report.matched.length === 0 &&
    report.alreadyInvited.length === 0 &&
    report.rejected.length === 0 &&
    report.repeated === 0
  );
}

export function reportFrom(
  eventId: string,
  results: QuickInviteOutcome[],
  nonce: string = randomUUID(),
): QuickAddReport {
  const ids = (outcome: QuickInviteOutcome["outcome"]): string[] =>
    results
      .filter((r) => r.outcome === outcome)
      .map((r) => ("familyId" in r ? r.familyId : ""))
      .filter((id) => id !== "");

  return {
    nonce,
    eventId,
    created: ids("CREATED"),
    matched: ids("MATCHED"),
    alreadyInvited: ids("ALREADY_INVITED"),
    repeated: results.filter((r) => r.outcome === "REPEATED").length,
    rejected: results
      .filter((r) => r.outcome === "REJECTED")
      .map((r) => r.address.slice(0, MAX_REJECTED_LENGTH)),
  };
}

/**
 * The cookie's value. Base64url over JSON, which is not a security measure and
 * is not meant to be one — it is how a mailbox with a comma in it survives a
 * `Set-Cookie` header. The cookie is `HttpOnly`; that is the protection.
 */
export function encodeReport(report: QuickAddReport): string {
  return Buffer.from(JSON.stringify(report), "utf8").toString("base64url");
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];

/**
 * The report back out of the cookie, or null.
 *
 * Null for anything that does not match the page it is being read on: a
 * different event, a nonce the URL did not ask for, a value that is not a
 * report at all. A cookie is whatever the browser sent, so none of its shape
 * is assumed.
 */
export function decodeReport(
  value: string | undefined,
  expected: { eventId: string; nonce: string | null },
): QuickAddReport | null {
  if (!value || !expected.nonce) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;

  const raw = parsed as Record<string, unknown>;
  if (raw.nonce !== expected.nonce || raw.eventId !== expected.eventId) {
    return null;
  }

  return {
    nonce: expected.nonce,
    eventId: expected.eventId,
    created: strings(raw.created),
    matched: strings(raw.matched),
    alreadyInvited: strings(raw.alreadyInvited),
    repeated: typeof raw.repeated === "number" ? raw.repeated : 0,
    rejected: strings(raw.rejected).map((r) => r.slice(0, MAX_REJECTED_LENGTH)),
  };
}
