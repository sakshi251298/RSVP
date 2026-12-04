import { z } from "zod";
import { getCurrentUser } from "@/auth/current-user";
import {
  badId,
  json,
  error,
  unauthorized,
  notFound,
  emailUnverified,
} from "@/lib/http";
import { inviteFamily, listInvitations } from "@/services/invitations";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const inviteSchema = z.object({
  familyId: z.string().uuid(),
});

export async function GET(request: Request, ctx: Ctx): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  const { id } = await ctx.params;
  const bad = badId({ id }, "Event");
  if (bad) return bad;
  const result = await listInvitations(id, user.id);
  if (!result.ok) return notFound("Event");

  return json({ invitations: result.value });
}

/**
 * Invite a household, or re-send to one already invited.
 *
 * 201 the first time, 200 on a re-send — the host sees which happened, and a
 * re-send is not pretending to have created anything. Both answers carry the
 * same link, because re-sending must not break the link already in circulation.
 */
export async function POST(request: Request, ctx: Ctx): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  const { id } = await ctx.params;
  const bad = badId({ id }, "Event");
  if (bad) return bad;

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return error(400, "INVALID_JSON", "Request body must be JSON.");
  }

  const parsed = inviteSchema.safeParse(payload);
  if (!parsed.success) {
    return error(
      422,
      "VALIDATION_FAILED",
      "An invitation needs the id of a household you own.",
      parsed.error.flatten(),
    );
  }

  const result = await inviteFamily(
    id,
    user.id,
    parsed.data.familyId,
    new Date(),
  );

  if (!result.ok) {
    // A household the caller does not own is reported as a missing household,
    // not as forbidden: confirming the id exists would leak that it belongs to
    // somebody else.
    if (result.reason === "EMAIL_UNVERIFIED") return emailUnverified();
    if (result.reason === "FAMILY_NOT_FOUND") return notFound("Family");
    if (result.reason === "EVENT_CANCELLED") {
      return error(
        409,
        "EVENT_CANCELLED",
        "This event has been cancelled, so it is not taking invitations.",
      );
    }
    return notFound("Event");
  }

  return json(result.value, result.created ? 201 : 200);
}
