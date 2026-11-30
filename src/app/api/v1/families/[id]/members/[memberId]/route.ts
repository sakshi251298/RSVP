import { z } from "zod";
import { getCurrentUser } from "@/auth/current-user";
import { badId, json, error, unauthorized, notFound } from "@/lib/http";
import { removeMember, updateMember } from "@/services/families";

export const dynamic = "force-dynamic";

/**
 * A patch body. `null` clears a field; an absent key leaves it alone — the
 * difference matters, because "remove this child's email" and "don't touch the
 * email" are different requests.
 *
 * `isActive` is here so a member can be retired (or reinstated) explicitly,
 * which is the spec's "mark inactive rather than delete".
 */
const patchSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    email: z.string().trim().email().max(320).nullable().optional(),
    phone: z.string().trim().min(1).max(50).nullable().optional(),
    relationship: z.string().trim().min(1).max(100).nullable().optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, {
    message: "Provide at least one field to change.",
  });

type Ctx = { params: Promise<{ id: string; memberId: string }> };

export async function PATCH(request: Request, ctx: Ctx): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  const { id, memberId } = await ctx.params;
  const bad = badId({ id, memberId }, "Member");
  if (bad) return bad;

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return error(400, "INVALID_JSON", "Request body must be JSON.");
  }

  const parsed = patchSchema.safeParse(payload);
  if (!parsed.success) {
    return error(
      422,
      "VALIDATION_FAILED",
      "The member details are not valid.",
      parsed.error.flatten(),
    );
  }

  const result = await updateMember(id, memberId, user.id, parsed.data);
  if (!result.ok) return notFound("Member");

  return json(result.value);
}

/**
 * Remove a member — or, if an RSVP already names them, retire them.
 *
 * The response says which happened (`outcome`) rather than pretending the two
 * are the same, so a client can tell the user "Ravi was kept on past responses
 * and will not be invited again" instead of silently showing them as gone.
 */
export async function DELETE(request: Request, ctx: Ctx): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  const { id, memberId } = await ctx.params;
  const bad = badId({ id, memberId }, "Member");
  if (bad) return bad;
  const result = await removeMember(id, memberId, user.id);
  if (!result.ok) return notFound("Member");

  return json({ outcome: result.outcome, member: result.member });
}
