import { getCurrentUser } from "@/auth/current-user";
import { json, unauthorized, forbidden } from "@/lib/http";
import { listAccounts } from "@/services/accounts";

export const dynamic = "force-dynamic";

/**
 * The account directory.
 *
 * The handler decides nothing. It establishes who is calling, hands the id to
 * `listAccounts`, and translates the answer — the role check is in the
 * service, in that function's result type, so this route could not skip it
 * without failing to typecheck. There is no `if (user.role === "ADMIN")`
 * anywhere in this file, and that is the shape every protected route in this
 * ticket takes.
 *
 * ## Why 403 and not 404
 *
 * Another host's event answers 404 in this codebase, because the existence of
 * somebody else's resource is itself private. This is the other case: `/admin/
 * accounts` is the same path for every caller and it is in the source tree, so
 * pretending it is absent hides nothing and only denies the refused caller any
 * way of understanding why. 403 with a plain reason, and no hint about who
 * does have access.
 */
export async function GET(request: Request): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  const result = await listAccounts(user.id);
  // The only way this fails: the caller's role does not permit it. The service
  // decided; this translates.
  if (!result.ok) return forbidden();

  return json({ accounts: result.value });
}
