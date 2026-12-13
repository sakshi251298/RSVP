import { z } from "zod";
import { submitRsvp } from "@/services/submit-rsvp";
import { json, error, notFound } from "@/lib/http";
import { checkPublicWriteAsync, rateLimited } from "@/lib/rate-limit";
import { RSVP_STATUSES } from "@/db/schema";

export const dynamic = "force-dynamic";

/**
 * Both answer shapes, in one body.
 *
 * `status` alone is what a one-question form sends: for a member it means
 * "about me", for an unlisted guest it is their household's answer. `attendance`
 * is the explicit per-person list, which only a member's credential may send
 * and only a main member may use to name anybody else. At least one of the two
 * has to be present — which shape is acceptable depends on the credential, and
 * the credential is not known here.
 */
const bodySchema = z
  .object({
    status: z.enum(RSVP_STATUSES).optional(),
    attendance: z
      .array(
        z.object({
          memberId: z.string().uuid(),
          status: z.enum(RSVP_STATUSES),
        }),
      )
      .max(100)
      .optional(),
    partySize: z.number().int().min(0).nullish(),
    message: z.string().max(2000).nullish(),
    attendeeNames: z.array(z.string().min(1).max(200)).max(100).optional(),
    householdName: z.string().min(1).max(200).nullish(),
  })
  .refine((body) => body.status !== undefined || body.attendance !== undefined, {
    message: "Send a status, per-person attendance, or both.",
  });

/**
 * Thin by design: parse, call the service, map the result to a response. The
 * rules live in `services/` and `domain/`, never here.
 *
 * One endpoint serves both link kinds. A guest holding a household invitation
 * link and a guest holding the event's general link arrive at the same place
 * and should not have to know which they were given; the service tells them
 * apart and gives the second an ad-hoc household.
 *
 * `ctx.params` is a Promise — Next 15 passes dynamic segments asynchronously, and
 * the test harness passes the same shape.
 */
export async function POST(
  request: Request,
  ctx: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await ctx.params;

  /**
   * Before the body is even read, and before the token is looked up: a
   * throttled caller should cost this process one store lookup, not a database
   * round trip, and should learn nothing about whether their token was real.
   */
  const allowance = await checkPublicWriteAsync(request, token);
  if (!allowance.ok) return rateLimited(allowance.retryAfterSeconds);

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

  const result = await submitRsvp({ token, ...parsed.data }, new Date());

  if (!result.ok) {
    if (result.reason === "INVITATION_NOT_FOUND") return notFound("Invitation");
    /**
     * 403, not 404, for the two refusals about *authority*. Both links are
     * real and both holders may read with them; what they may not do is write
     * this particular thing, and saying so plainly is better than pretending
     * the link is broken.
     */
    if (
      result.reason === "VIEW_LINK_CANNOT_SUBMIT" ||
      result.reason === "CANNOT_ANSWER_FOR_OTHERS"
    ) {
      return error(403, result.reason, result.message);
    }
    /**
     * Every broken rule is a 422 carrying its own code. A closed or cancelled
     * event is arguably a 409, but the guest's situation is identical in all of
     * these cases — the answer was understood and refused — and one status with
     * a precise code is easier for the page to render than a split the guest
     * cannot see.
     */
    return error(422, result.reason, result.message);
  }

  return json({
    id: result.rsvp.id,
    status: result.rsvp.status,
    answerShape: result.rsvp.answerShape,
    partySize: result.rsvp.partySize,
    message: result.rsvp.message,
    attendees: result.attendees,
    attendance: result.attendance,
    responseToken: result.responseToken,
    updatedAt: result.rsvp.updatedAt,
  });
}
