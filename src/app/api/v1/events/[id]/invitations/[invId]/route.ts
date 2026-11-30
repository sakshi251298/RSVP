import { getCurrentUser } from "@/auth/current-user";
import { badId, json, unauthorized, notFound } from "@/lib/http";
import { revokeInvitation } from "@/services/invitations";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string; invId: string }> };

/**
 * Withdraw an invitation: the household's view link and the owner's response
 * link both stop opening anything from here on.
 *
 * `DELETE` rather than a status field, because withdrawing is what the host is
 * doing; the row survives so the guest list still shows that this household was
 * invited. An invitation on somebody else's event, or on another event of the
 * caller's own, is reported as missing for the usual reason — confirming the id
 * exists would already say something about an event the caller cannot see.
 */
export async function DELETE(request: Request, ctx: Ctx): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  const { id, invId } = await ctx.params;
  const bad = badId({ id, invId }, "Invitation");
  if (bad) return bad;
  const result = await revokeInvitation(id, user.id, invId, new Date());
  if (!result.ok) return notFound("Invitation");

  return json(result.value);
}
