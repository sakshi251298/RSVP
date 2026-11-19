import { publicInvitation } from "@/services/public-invitation";
import { json, notFound } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * The invitation as a guest holding the link may read it: no account, no
 * session. Serves both link kinds — a household's invitation link and the
 * event's general link — because a guest should not have to know which they
 * were handed.
 *
 * The shape returned is the service's, minus nothing and plus nothing: the
 * host's identity, the guest list, other households' answers and the response
 * credential all stay out of it. A public page is read by whoever has the
 * link, including whoever it was forwarded to.
 */
export async function GET(
  _request: Request,
  ctx: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await ctx.params;

  const view = await publicInvitation(token);
  if (!view) return notFound("Invitation");

  return json(view);
}
