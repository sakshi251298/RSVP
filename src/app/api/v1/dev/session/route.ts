import { getCurrentUser } from "@/auth/current-user";
import { sessionCookieHeader } from "@/auth/session-cookie";
import { error, notFound } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * Put a session cookie in a browser so a human can look at the dashboard.
 *
 * **This is not a login, and it is not available in production.**
 *
 * There is no login flow in this project by ruling, and the session cookie is
 * only obtainable from `POST /api/v1/session` presenting a bearer token. A
 * browser cannot be made to send an `Authorization` header by typing a URL, so
 * a person wanting to *see* the host dashboard needed a terminal and a curl
 * invocation to get the cookie in place first. That is a bad way to spend an
 * afternoon of manual testing, and it is the entire reason this file exists.
 *
 * What it does: verify a session token that already exists, set the same cookie
 * `POST /api/v1/session` sets, and redirect. It creates no session, mints
 * nothing, and grants no access that the token did not already carry — the
 * lookup is `getCurrentUser`, the same table, expiry and revocation as every
 * other path.
 *
 * What is wrong with it: the token arrives in a query string, which puts a live
 * credential in browser history, in the referrer of anything the destination
 * page links to, and in the server's access log. That is exactly what the move
 * to a cookie was for. The trade is acceptable only because this cannot exist
 * where the credentials are real, which is checked first and before anything
 * else — and reported as 404, so production does not even admit the route is
 * here.
 */
export async function GET(request: Request): Promise<Response> {
  // First, before the token is read or anything is looked up.
  if (process.env.NODE_ENV === "production") return notFound();

  const url = new URL(request.url);
  const token = url.searchParams.get("token") ?? "";
  const to = url.searchParams.get("to") ?? "/";

  if (!isSameSitePath(to)) {
    return error(
      400,
      "INVALID_REDIRECT",
      "`to` must be a path on this site, beginning with a single '/'.",
    );
  }

  // Re-presented as a bearer token so this uses the one session lookup in the
  // project rather than a second copy of it. An expired or revoked session is
  // refused here exactly as it is everywhere else, and no cookie is set: a
  // cookie carrying a dead token would only produce a confusing sign-in card
  // two pages later.
  const user = await getCurrentUser(
    new Request(url.origin, { headers: { authorization: `Bearer ${token}` } }),
  );
  if (!user) {
    return error(
      401,
      "UNAUTHORIZED",
      "That is not a live session token. This route carries an existing " +
        "session into the browser; it cannot create one.",
    );
  }

  // 303, not 302: the result of this GET is "go and look at that page", and 303
  // is the status that says so without inviting a replay of this URL.
  return new Response(null, {
    status: 303,
    headers: { location: to, "set-cookie": sessionCookieHeader(token) },
  });
}

/**
 * Is `to` a path on this site?
 *
 * An open redirect is still an open redirect in development, and this one would
 * send the browser off with a live session cookie freshly installed. So the
 * destination must be a relative path and nothing else: one leading slash, and
 * no second character that a browser would read as the start of an authority or
 * a scheme.
 *
 *   - `//evil.test` is protocol-relative and goes off-site.
 *   - `/\evil.test` and `\\evil.test` are read as authorities by browsers that
 *     normalise backslashes, which is most of them.
 *   - An absolute URL is refused even when it is same-origin: there is no
 *     reason to type one here, and allowing it means parsing and comparing
 *     origins, which is where this kind of check usually goes wrong.
 */
function isSameSitePath(to: string): boolean {
  if (!to.startsWith("/")) return false;
  if (to.length > 1 && (to[1] === "/" || to[1] === "\\")) return false;
  if (to.includes("\\")) return false;
  return true;
}
