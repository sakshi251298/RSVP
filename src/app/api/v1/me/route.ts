import { getCurrentUser } from "@/auth/current-user";
import { json, unauthorized } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * Smallest possible authenticated endpoint: it exists to exercise the session.
 *
 * It reports the caller's **own** role, which is the one place a role is safe
 * to put on the wire — the subject is the caller, so it says nothing they could
 * not already infer from what the application lets them do. It exists for a
 * client that wants to render its navigation, and it is not an authorization
 * answer: nothing is permitted because `/me` said so, and no protected route
 * anywhere takes a role from a client. See `auth/permissions`.
 */
export async function GET(request: Request): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();
  return json({ id: user.id, email: user.email, role: user.role });
}
