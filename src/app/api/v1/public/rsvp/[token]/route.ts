import { z } from "zod";
import { json, error, notFound } from "@/lib/http";
import { checkPublicWriteAsync, rateLimited } from "@/lib/rate-limit";
import { RSVP_STATUSES } from "@/db/schema";
import { submitRsvp } from "@/services/submit-rsvp";
import {
  resolveResponseToken,
  responseTokenView,
} from "@/services/rsvp-response";

export const dynamic = "force-dynamic";

/**
 * The household's own answer, reachable with the response token and nothing
 * else: no account, no session, and emphatically not the invitation link that
 * every member of the household holds.
 *
 * `GET` shows what is on file so a returning owner edits rather than retypes.
 * `PATCH` replaces it. There is no `DELETE` and no `POST` here — an answer is
 * upserted against UNIQUE(event_id, family_id), so a second response for a
 * household is not something this endpoint can express.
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
  })
  .refine((body) => body.status !== undefined || body.attendance !== undefined, {
    message: "Send a status, per-person attendance, or both.",
  });

export async function GET(
  _request: Request,
  ctx: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await ctx.params;

  /**
   * Narrow on purpose, and the same shape the invitation view returns. A
   * revoked token, a superseded generation and a token that never existed all
   * look the same from out here, which is what a guesser should see.
   */
  const view = await responseTokenView(token);
  if (!view) return notFound("Response");

  return json(view);
}

export async function PATCH(
  request: Request,
  ctx: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await ctx.params;

  // Same guard as the submit endpoint, and for the same reason: this is a
  // write reachable with a link alone.
  const allowance = await checkPublicWriteAsync(request, token);
  if (!allowance.ok) return rateLimited(allowance.retryAfterSeconds);

  // Only a response token edits an existing answer. An event's general link
  // can start one (at the submit endpoint), but it identifies no household, so
  // here it is simply not a thing that opens anything.
  if (!(await resolveResponseToken(token))) return notFound("Response");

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

  /**
   * The same write path as a first submission, deliberately: one upsert
   * against UNIQUE(event_id, family_id) means an update cannot create a second
   * response, and every rule — deadline, party size, attendee names — is
   * enforced on a change exactly as it was on the original answer.
   */
  const result = await submitRsvp({ token, ...parsed.data }, new Date());

  if (!result.ok) {
    if (result.reason === "INVITATION_NOT_FOUND") return notFound("Response");
    // Reaching this endpoint with a view link, or naming somebody else's
    // attendance without the standing to, is the same refusal as at the submit
    // endpoint, for the same reasons.
    if (
      result.reason === "VIEW_LINK_CANNOT_SUBMIT" ||
      result.reason === "CANNOT_ANSWER_FOR_OTHERS"
    ) {
      return error(403, result.reason, result.message);
    }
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
    updatedAt: result.rsvp.updatedAt,
  });
}
