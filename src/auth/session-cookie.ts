import { getCurrentUser, type CurrentUser } from "@/auth/current-user";

/**
 * How a browser carries the host's session.
 *
 * The dashboard page originally took the session token as `?token=` in the
 * query string, because there is no login flow in this project by ruling and a
 * server-rendered page cannot read an `Authorization` header a browser was
 * never going to send. That stand-in put a live credential in browser history,
 * in the referrer of anything the page linked to, in the server's access log
 * and in every proxy between. A cookie fixes all four, and `HttpOnly` adds one
 * the query string never had: script on the page cannot read it either, so an
 * injected script cannot post the host's session anywhere.
 *
 * The cookie carries exactly the same opaque session token the API takes as a
 * bearer credential, so there is one session concept, one `sessions` table and
 * one expiry — nothing new to revoke, and no second kind of credential to
 * reason about.
 */
export const SESSION_COOKIE = "rsvp_session";

/**
 * A week: long enough to be useful, short enough that a stale laptop forgets.
 *
 * Exported because sign-in stamps `sessions.expires_at` with the same span, and
 * two numbers would mean either a cookie the browser keeps sending after the
 * server stopped honouring it, or a session the server honours after the
 * browser has thrown the cookie away.
 */
export const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;
const MAX_AGE_SECONDS = SESSION_MAX_AGE_SECONDS;

/**
 * `SameSite=Lax`, not `Strict`: the host follows a link to their dashboard from
 * their own email, and `Strict` would drop the cookie on exactly that
 * navigation and show them a sign-in card. `Lax` still withholds the cookie
 * from cross-site POSTs, which is the CSRF case that matters — and the write
 * endpoints take the bearer token, never this cookie.
 *
 * `Secure` only outside development, because a cookie marked `Secure` is not
 * stored over plain http and local development has no certificate.
 */
export function sessionCookieHeader(token: string): string {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${MAX_AGE_SECONDS}`,
  ];
  if (process.env.NODE_ENV === "production") parts.push("Secure");
  return parts.join("; ");
}

/** The same cookie, expired: the browser drops it immediately. */
export function clearedSessionCookieHeader(): string {
  const parts = [
    `${SESSION_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (process.env.NODE_ENV === "production") parts.push("Secure");
  return parts.join("; ");
}

/** The session token out of a raw `Cookie` header, or null. */
export function sessionTokenFromCookieHeader(
  header: string | null | undefined,
): string | null {
  if (!header) return null;
  for (const pair of header.split(";")) {
    const index = pair.indexOf("=");
    if (index === -1) continue;
    if (pair.slice(0, index).trim() !== SESSION_COOKIE) continue;
    const value = pair.slice(index + 1).trim();
    return value ? decodeURIComponent(value) : null;
  }
  return null;
}

/**
 * Who is calling, counting the cookie as well as the bearer header.
 *
 * Reads only: the host's dashboard and its CSV export. Writes keep taking the
 * bearer token alone, so no state-changing endpoint can be driven by a cookie
 * a browser attached on somebody else's say-so.
 *
 * The lookup is the ordinary one — same table, same expiry, same revocation.
 * A cookie is a way of carrying the credential, not a second kind of it.
 */
export async function currentUserForRead(
  request: Request,
  now: Date = new Date(),
): Promise<CurrentUser | null> {
  const fromHeader = await getCurrentUser(request, now);
  if (fromHeader) return fromHeader;

  const token = sessionTokenFromCookieHeader(request.headers.get("cookie"));
  if (!token) return null;

  // Re-presented as a bearer token so there is exactly one lookup in the
  // project, and no chance of the two drifting apart.
  return getCurrentUser(
    new Request(request.url, { headers: { authorization: `Bearer ${token}` } }),
    now,
  );
}

/**
 * The same, for a server component, which gets no `Request`. `next/headers` is
 * only reachable inside a request scope, so this is the one place that imports
 * it — a page calls this and nothing else.
 */
export async function currentUserFromCookieStore(
  now: Date = new Date(),
): Promise<CurrentUser | null> {
  const { cookies } = await import("next/headers");
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  return getCurrentUser(
    new Request("http://localhost/host", {
      headers: { authorization: `Bearer ${token}` },
    }),
    now,
  );
}
