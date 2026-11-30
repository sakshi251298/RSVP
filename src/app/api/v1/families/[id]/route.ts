import { z } from "zod";
import { getCurrentUser } from "@/auth/current-user";
import { badId, json, error, unauthorized, notFound } from "@/lib/http";
import { deleteFamily, getFamily, renameFamily } from "@/services/families";

export const dynamic = "force-dynamic";

const renameSchema = z.object({
  name: z.string().trim().min(1).max(200),
});

type Ctx = { params: Promise<{ id: string }> };

/**
 * Someone else's household is reported as 404, not 403: confirming that a
 * family id exists would already leak that another user has one.
 */
export async function GET(request: Request, ctx: Ctx): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  const { id } = await ctx.params;
  const bad = badId({ id }, "Family");
  if (bad) return bad;
  const result = await getFamily(id, user.id);
  if (!result.ok) return notFound("Family");

  return json(result.value);
}

export async function PATCH(request: Request, ctx: Ctx): Promise<Response> {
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

  const parsed = renameSchema.safeParse(payload);
  if (!parsed.success) {
    return error(
      422,
      "VALIDATION_FAILED",
      "A household needs a name.",
      parsed.error.flatten(),
    );
  }

  const result = await renameFamily(id, user.id, parsed.data.name);
  if (!result.ok) return notFound("Family");

  return json(result.value);
}

export async function DELETE(request: Request, ctx: Ctx): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  const { id } = await ctx.params;
  const bad = badId({ id }, "Family");
  if (bad) return bad;
  const result = await deleteFamily(id, user.id);
  if (!result.ok) return notFound("Family");

  return new Response(null, { status: 204 });
}
