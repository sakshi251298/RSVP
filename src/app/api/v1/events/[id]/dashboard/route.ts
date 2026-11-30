import { currentUserForRead } from "@/auth/session-cookie";
import { badId, json, error, unauthorized, notFound } from "@/lib/http";
import {
  eventDashboard,
  householdsCsv,
  STATUS_FILTERS,
  type StatusFilter,
} from "@/services/dashboard";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * The host's view of who is coming.
 *
 * Thin, like every other route here: authenticate, call the service, map the
 * result. Another host's event is a 404 rather than a 403 — the existence of
 * somebody else's guest list is itself private.
 *
 * A read, so it takes the host's session cookie as well as the bearer token:
 * the dashboard page's "Export CSV" is an ordinary link the browser follows,
 * and the alternative was putting the credential back into a URL.
 */
export async function GET(request: Request, ctx: Ctx): Promise<Response> {
  const user = await currentUserForRead(request);
  if (!user) return unauthorized();

  const { id } = await ctx.params;
  const bad = badId({ id }, "Event");
  if (bad) return bad;
  const url = new URL(request.url);

  const statusParam = url.searchParams.get("status");
  let statuses: StatusFilter[] | null = null;
  if (statusParam !== null) {
    const requested = statusParam
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    const unknown = requested.filter(
      (s) => !STATUS_FILTERS.includes(s as StatusFilter),
    );
    if (unknown.length > 0 || requested.length === 0) {
      return error(
        422,
        "VALIDATION_FAILED",
        `status must be a comma-separated list of ${STATUS_FILTERS.join(", ")}.`,
      );
    }
    statuses = requested as StatusFilter[];
  }

  const result = await eventDashboard(id, user.id, {
    query: url.searchParams.get("q"),
    statuses,
  });
  if (!result.ok) return notFound("Event");

  /**
   * The export is the same read, in a different wrapper — it honours the same
   * filter the host is looking at, so "export what I can see" needs no second
   * concept. It is deliberately not a separate endpoint with its own query.
   */
  if (url.searchParams.get("format") === "csv") {
    const filename = `guest-list-${result.value.event.id}.csv`;
    return new Response(householdsCsv(result.value.households), {
      status: 200,
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${filename}"`,
      },
    });
  }

  return json(result.value);
}
