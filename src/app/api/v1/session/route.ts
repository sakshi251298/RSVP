import { getCurrentUser } from "@/auth/current-user";
import { bearerToken } from "@/lib/tokens";
import { unauthorized } from "@/lib/http";
import {
  sessionCookieHeader,
  clearedSessionCookieHeader,
} from "@/auth/session-cookie";

export const dynamic = "force-dynamic";

/**
 * Trade a session token for a cookie the browser will carry.
 *
 * This is not a login: there is no login in this project by ruling, and this
 * endpoint creates no session. It takes a session that already exists, proves
 * it is live by looking it up, and hands the browser the same token back as an
 * `HttpOnly` cookie so that pages stop needing it in their URLs.
 *
 * It is the whole of the migration away from `?token=`: one request, after
 * which the credential is in a header the browser sends and nothing else can
 * read.
 */
export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  // Non-null by construction: `getCurrentUser` only returns a user when it
  // found a live session behind this exact token.
  const token = bearerToken(request)!;

  return new Response(null, {
    status: 204,
    headers: { "set-cookie": sessionCookieHeader(token) },
  });
}

/**
 * Forget the cookie. The session row itself is untouched — this says "not on
 * this browser", not "end this session everywhere", and revoking a session is
 * a different act that belongs with real auth in Phase 1.
 */
export async function DELETE(_request: Request): Promise<Response> {
  return new Response(null, {
    status: 204,
    headers: { "set-cookie": clearedSessionCookieHeader() },
  });
}
