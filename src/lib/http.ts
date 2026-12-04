/**
 * Response helpers. Route handlers return plain `Response` objects so the same
 * handler works under Next and under a bare `Request` in tests; nothing here
 * depends on `NextResponse`.
 */
export function json(body: unknown, status = 200): Response {
  return Response.json(body as object, { status });
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

export function error(
  status: number,
  code: string,
  message: string,
  details?: unknown,
): Response {
  const body: ApiErrorBody = { error: { code, message, ...(details ? { details } : {}) } };
  return Response.json(body, { status });
}

export const unauthorized = () =>
  error(401, "UNAUTHORIZED", "Authentication required.");

export const forbidden = () =>
  error(403, "FORBIDDEN", "You do not have access to this resource.");

export const notFound = (what = "Resource") =>
  error(404, "NOT_FOUND", `${what} not found.`);

/**
 * The one refusal for an account that has not proved its email address.
 *
 * Here beside the other refusals rather than in `services/email-verification`,
 * for the same reason none of the others lives in a service: a service that
 * built `Response` objects would be a service the test harness has to go
 * through HTTP to call. The *rule* is in the service — it decides — and this is
 * only how the decision is spelled on the wire.
 *
 * Its own code, not a plain `forbidden()`: a client cannot do anything useful
 * with "forbidden", and this is the one 403 in the app that the caller can
 * actually fix. The message says how, and names no other account.
 */
export const emailUnverified = () =>
  error(
    403,
    "EMAIL_UNVERIFIED",
    "Confirm your email address before creating an event or inviting anyone. " +
      "We sent a link when you signed up; visit /verify to send it again.",
  );

/**
 * Is this path segment a UUID?
 *
 * Every `[id]` segment in this app is fed to a query against a `uuid` column,
 * and Postgres raises `22P02 invalid input syntax for type uuid` for anything
 * that is not one. Unguarded, that escaped the handler and became a 500 — a
 * database error, with the column and the offending literal in it, for what is
 * really just a bad link.
 *
 * Strict on purpose: the canonical 8-4-4-4-12 hex form, which is what
 * `gen_random_uuid()` emits and what every id in this app therefore is. Postgres
 * would also accept a braced or unhyphenated spelling, but nothing in this app
 * ever produces one, so accepting them here would only widen what reaches the
 * database for no reader's benefit.
 *
 * Version and variant nibbles are deliberately *not* checked. They are not what
 * makes a literal castable, and pinning them would make this guard reject ids a
 * future `uuid_generate_v7()` or a seeded fixture produces — a guard that
 * refuses real rows is worse than the 500 it replaced.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string | undefined | null): boolean {
  return typeof value === "string" && UUID.test(value);
}

/**
 * The guard every id-bearing route runs before it queries anything.
 *
 * Returns a 404 `Response` when any segment given is not a UUID, and `null`
 * when they are all fine — so a handler reads:
 *
 *     const bad = badId({ id }, "Event");
 *     if (bad) return bad;
 *
 * **404, not 400.** This codebase already decided that another host's event is
 * a 404 rather than a 403, because the existence of someone else's event is
 * itself private. A malformed id has to be indistinguishable from an absent
 * one for the same reason: if a bad id answered 400 and a well-formed unknown
 * one answered 404, the status code would tell a prober which of their guesses
 * were the right *shape* — a free hint, and the only thing a prober wants.
 *
 * It takes the segments as an object so the message can stay generic while the
 * check covers every id in the path. A route with two ids refuses on either:
 * a well-formed event with a malformed invitation id is still a bad link.
 *
 * This runs *before* the body is read. The id is wrong whatever the body says,
 * and checking the body first would let a malformed id with valid JSON through
 * to the database.
 */
export function badId(
  segments: Record<string, string | undefined>,
  what = "Resource",
): Response | null {
  for (const value of Object.values(segments)) {
    if (!isUuid(value)) return notFound(what);
  }
  return null;
}
