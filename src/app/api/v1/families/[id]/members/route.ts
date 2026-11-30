import { z } from "zod";
import { getCurrentUser } from "@/auth/current-user";
import { badId, json, error, unauthorized, notFound } from "@/lib/http";
import { addMember } from "@/services/families";

export const dynamic = "force-dynamic";

/**
 * `email` and `phone` are optional, and that is a product rule rather than
 * laxity: a child or a grandparent without an address is still a member of the
 * household and still counts in its headcount. When the invitation fan-out
 * reaches them it reports them as skipped; it never drops them.
 */
const memberSchema = z.object({
  name: z.string().trim().min(1).max(200),
  email: z.string().trim().email().max(320).nullish(),
  phone: z.string().trim().min(1).max(50).nullish(),
  relationship: z.string().trim().min(1).max(100).nullish(),
});

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, ctx: Ctx): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  const { id } = await ctx.params;
  const bad = badId({ id }, "Family");
  if (bad) return bad;

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return error(400, "INVALID_JSON", "Request body must be JSON.");
  }

  const parsed = memberSchema.safeParse(payload);
  if (!parsed.success) {
    return error(
      422,
      "VALIDATION_FAILED",
      "The member details are not valid.",
      parsed.error.flatten(),
    );
  }

  const result = await addMember(id, user.id, parsed.data);
  if (!result.ok) return notFound("Family");

  return json(result.value, 201);
}
