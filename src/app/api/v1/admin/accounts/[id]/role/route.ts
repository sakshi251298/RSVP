import { z } from "zod";
import { getCurrentUser } from "@/auth/current-user";
import {
  badId,
  json,
  error,
  unauthorized,
  forbidden,
  notFound,
} from "@/lib/http";
import { assignRole } from "@/services/accounts";
import { USER_ROLES } from "@/db/schema";

export const dynamic = "force-dynamic";

/**
 * Promote or demote an account.
 *
 * As with the directory, the handler decides nothing about authorization: the
 * gate is inside `assignRole`, in its result type. What this file does own is
 * the shape of the request — that `role` is one of the three we know, checked
 * before anything is written.
 */
const roleSchema = z.object({ role: z.enum(USER_ROLES) });

type Ctx = { params: Promise<{ id: string }> };

/**
 * POST rather than PATCH, and a `/role` sub-resource rather than a partial
 * update of the account.
 *
 * The operation is "set this account's role", not "merge these fields into
 * this account" — there is no other field an administrator may write here, and
 * a general account-patch endpoint would be a place for one to appear without
 * anybody deciding it should. A narrow endpoint is also a narrow thing to
 * audit when the audit log the requirements ask for arrives.
 */
export async function POST(request: Request, ctx: Ctx): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  const { id } = await ctx.params;
  const bad = badId({ id }, "Account");
  if (bad) return bad;

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return error(400, "INVALID_JSON", "Request body must be JSON.");
  }

  const parsed = roleSchema.safeParse(payload);
  if (!parsed.success) {
    return error(
      422,
      "VALIDATION_FAILED",
      `A role must be one of ${USER_ROLES.join(", ")}.`,
      parsed.error.flatten(),
    );
  }

  const result = await assignRole(user.id, id, parsed.data.role);

  if (!result.ok) {
    switch (result.reason) {
      case "FORBIDDEN":
        return forbidden();
      case "NOT_FOUND":
        return notFound("Account");
      case "CANNOT_CHANGE_OWN_ROLE":
        // 409, not 403: the caller has the permission and the request is
        // well-formed — it conflicts with a rule about the state of the world,
        // which is what a conflict is. A 403 here would read as "you are not
        // an administrator", which is the opposite of what happened.
        return error(
          409,
          "CANNOT_CHANGE_OWN_ROLE",
          "You cannot change your own role. Ask another administrator.",
        );
    }
  }

  return json(result.value);
}
