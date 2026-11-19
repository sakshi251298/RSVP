import { getCurrentUser } from "@/auth/current-user";
import { json, unauthorized } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Smallest possible authenticated endpoint: it exists to exercise the session. */
export async function GET(request: Request): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();
  return json({ id: user.id, email: user.email });
}
