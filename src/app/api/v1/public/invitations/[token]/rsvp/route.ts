import { z } from "zod";
import { submitRsvp } from "@/services/submit-rsvp";
import { json, error, notFound } from "@/lib/http";
import { RSVP_STATUSES } from "@/db/schema";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  status: z.enum(RSVP_STATUSES),
  partySize: z.number().int().min(0).nullish(),
  message: z.string().max(2000).nullish(),
  attendeeNames: z.array(z.string().min(1).max(200)).max(100).optional(),
});

/**
 * Thin by design: parse, call the service, map the result to a response. The
 * rules live in `services/` and `domain/`, never here.
 *
 * `ctx.params` is a Promise — Next 15 passes dynamic segments asynchronously, and
 * the test harness passes the same shape.
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await ctx.params;

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return error(400, "INVALID_JSON", "Request body must be JSON.");
  }

  const parsed = bodySchema.safeParse(payload);
  if (!parsed.success) {
    return error(
      422,
      "VALIDATION_FAILED",
      "The submitted response is not valid.",
      parsed.error.flatten(),
    );
  }

  const result = await submitRsvp(
    { invitationToken: token, ...parsed.data },
    new Date(),
  );

  if (!result.ok) return notFound("Invitation");

  return json({
    id: result.rsvp.id,
    status: result.rsvp.status,
    partySize: result.rsvp.partySize,
    message: result.rsvp.message,
    attendees: result.attendees,
    updatedAt: result.rsvp.updatedAt,
  });
}
