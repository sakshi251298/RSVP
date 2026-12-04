import { z } from "zod";
import { getCurrentUser } from "@/auth/current-user";
import { json, error, unauthorized, forbidden } from "@/lib/http";
import { createFamily, listFamilies } from "@/services/families";

export const dynamic = "force-dynamic";

const createSchema = z.object({
  name: z.string().trim().min(1).max(200),
});

/** The caller's own households. Never anybody else's — see services/families. */
export async function GET(request: Request): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  return json({ families: await listFamilies(user.id) });
}

export async function POST(request: Request): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return error(400, "INVALID_JSON", "Request body must be JSON.");
  }

  const parsed = createSchema.safeParse(payload);
  if (!parsed.success) {
    return error(
      422,
      "VALIDATION_FAILED",
      "A household needs a name.",
      parsed.error.flatten(),
    );
  }

  const result = await createFamily(user.id, parsed.data.name);
  // The only way this fails: the caller's role does not permit running
  // households at all. The service decided; this translates.
  if (!result.ok) return forbidden();

  return json(result.value, 201);
}
