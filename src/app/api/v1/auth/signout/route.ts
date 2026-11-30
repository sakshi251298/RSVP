import {
  clearedSessionCookieHeader,
  sessionTokenFromCookieHeader,
} from "@/auth/session-cookie";
import { redirectTo, sameSitePath } from "@/auth/credentials-request";
import { bearerToken } from "@/lib/tokens";
import { signOut } from "@/services/auth";

export const dynamic = "force-dynamic";

/**
 * Sign out: clear the cookie **and** revoke the session row.
 *
 * `POST /api/v1/session` already had a `DELETE` that forgets the cookie. That
 * is a different act and is left alone: it says "not on this browser" and
 * leaves the session live, which is what the cookie-exchange endpoint is for.
 * This one ends the session. A sign-out button that only dropped the cookie
 * would leave a working credential behind for anyone who had copied it, which
 * is precisely what someone signing out of a shared machine is trying to
 * prevent.
 *
 * **It always answers the same way.** No session, an expired one, a token that
 * was never real, the same token twice — all 204, all with the cookie cleared.
 * A 401 here would make sign-out a liveness oracle for tokens, and it would
 * also mean a person whose session quietly expired gets an error page for
 * pressing the one button that cannot fail.
 *
 * It accepts the credential as a bearer token or as the cookie, because a
 * browser form can only send the cookie.
 */
export async function POST(request: Request): Promise<Response> {
  const token =
    bearerToken(request) ??
    sessionTokenFromCookieHeader(request.headers.get("cookie"));

  await signOut(token);

  const cookie = clearedSessionCookieHeader();

  // A browser form post gets sent somewhere to look at; an API client gets the
  // status. Same work either way — only the answer's shape differs.
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("form-urlencoded")) {
    let next = "/";
    try {
      next = sameSitePath(String((await request.formData()).get("next") ?? "/"));
    } catch {
      // No body, or not a form after all. The default landing page is fine.
    }
    return redirectTo(next, cookie);
  }

  return new Response(null, { status: 204, headers: { "set-cookie": cookie } });
}
