import { getCurrentUser } from "@/auth/current-user";
import { json, unauthorized, notFound } from "@/lib/http";
import { getEvent } from "@/services/events";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Another host's event is reported as 404, not 403 — same reasoning as
 * families: the existence of someone else's event is itself private.
 */
export async function GET(request: Request, ctx: Ctx): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  const { id } = await ctx.params;
  const result = await getEvent(id, user.id);
  if (!result.ok) return notFound("Event");

  return json(result.value);
}
