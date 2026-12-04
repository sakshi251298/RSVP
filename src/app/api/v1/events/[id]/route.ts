import { z } from "zod";
import { getCurrentUser } from "@/auth/current-user";
import { badId, json, error, unauthorized, notFound } from "@/lib/http";
import { getEvent, updateEvent } from "@/services/events";
import { EVENT_STATUSES } from "@/db/schema";
import { isValidTimeZone } from "@/domain/timezone";
import { parseThemeColor } from "@/lib/event-theme";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const isoDate = z
  .string()
  .datetime({ offset: true })
  .transform((value) => new Date(value));

/**
 * Every field optional, because this is a partial update: an absent field is
 * left alone, an explicit `null` clears it. Date ordering is not checked here —
 * it depends on the fields that did not arrive, so the service judges the event
 * as it will be.
 */
const eventPatchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().max(5000).nullish(),
  location: z.string().max(500).nullish(),
  startsAt: isoDate.nullish(),
  endsAt: isoDate.nullish(),
  timezone: z
    .string()
    .trim()
    .min(1)
    .refine(isValidTimeZone, { message: "Not a recognised IANA time zone name." })
    .optional(),
  rsvpDeadline: isoDate.nullish(),
  maxPartySize: z.number().int().min(1).max(1000).nullish(),
  /**
   * The accent colour, normalised by the same function that reads it back —
   * so what is stored is exactly what the invitation page paints with, and a
   * colour nothing can render is refused here rather than stored and then
   * silently ignored. See `lib/event-theme`.
   */
  themeColor: z
    .string()
    .trim()
    .transform(parseThemeColor)
    .refine((value) => value !== null, {
      message: "A colour must be three or six hex digits, like #a21caf.",
    })
    .nullish(),
  status: z.enum(EVENT_STATUSES).optional(),
});

/**
 * Another host's event is reported as 404, not 403 — same reasoning as
 * families: the existence of someone else's event is itself private.
 */
export async function GET(request: Request, ctx: Ctx): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  const { id } = await ctx.params;
  const bad = badId({ id }, "Event");
  if (bad) return bad;
  const result = await getEvent(id, user.id);
  if (!result.ok) return notFound("Event");

  return json(result.value);
}

/**
 * Change an event, cancelling included — `{"status":"CANCELLED"}`.
 *
 * A cancellation is an ordinary field change rather than its own endpoint
 * because it is an ordinary field: the event stays, its guests keep their
 * links, and what a cancelled event refuses is decided where the refusals are
 * enforced, not here. A host who was wrong, or whose plans came back together,
 * sends `PUBLISHED` and the event is on again.
 */
export async function PATCH(request: Request, ctx: Ctx): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  const { id } = await ctx.params;
  const bad = badId({ id }, "Event");
  if (bad) return bad;

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return error(400, "INVALID_JSON", "Request body must be JSON.");
  }

  const parsed = eventPatchSchema.safeParse(payload);
  if (!parsed.success) {
    return error(
      422,
      "VALIDATION_FAILED",
      "The event details are not valid.",
      parsed.error.flatten(),
    );
  }

  const result = await updateEvent(id, user.id, parsed.data);
  if (!result.ok) {
    if (result.reason === "INVALID_DATES") {
      return error(422, "VALIDATION_FAILED", result.message);
    }
    return notFound("Event");
  }

  return json(result.value);
}
