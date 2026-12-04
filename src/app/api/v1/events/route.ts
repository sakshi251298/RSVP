import { z } from "zod";
import { getCurrentUser } from "@/auth/current-user";
import {
  json,
  error,
  unauthorized,
  forbidden,
  emailUnverified,
} from "@/lib/http";
import { createEvent, listEvents } from "@/services/events";
import { EVENT_STATUSES } from "@/db/schema";
import { isValidTimeZone } from "@/domain/timezone";
import { parseThemeColor } from "@/lib/event-theme";

export const dynamic = "force-dynamic";

/** ISO-8601 instant in, `Date` out. Nothing here accepts a naive local string. */
const isoDate = z
  .string()
  .datetime({ offset: true })
  .transform((value) => new Date(value));

// Not exported: Next treats every export of a route module as a route
// convention and `next build` fails the generated type check on anything it
// does not recognise. Nothing outside this file used it.
const eventInputSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    description: z.string().max(5000).nullish(),
    location: z.string().max(500).nullish(),
    startsAt: isoDate.nullish(),
    endsAt: isoDate.nullish(),
    timezone: z.string().trim().min(1).refine(isValidTimeZone, {
      message: "Not a recognised IANA time zone name.",
    }),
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
  })
  .refine(
    (v) => !v.startsAt || !v.rsvpDeadline || v.rsvpDeadline <= v.startsAt,
    {
      path: ["rsvpDeadline"],
      // A deadline after the start would let someone answer an event already
      // under way; the host almost certainly meant the other order.
      message: "The RSVP deadline must not be after the event starts.",
    },
  )
  .refine((v) => !v.startsAt || !v.endsAt || v.endsAt >= v.startsAt, {
    path: ["endsAt"],
    message: "The event cannot end before it starts.",
  });

export async function GET(request: Request): Promise<Response> {
  const user = await getCurrentUser(request);
  if (!user) return unauthorized();

  return json({ events: await listEvents(user.id) });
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

  const parsed = eventInputSchema.safeParse(payload);
  if (!parsed.success) {
    return error(
      422,
      "VALIDATION_FAILED",
      "The event details are not valid.",
      parsed.error.flatten(),
    );
  }

  const result = await createEvent(user.id, parsed.data);
  // Two independent gates can refuse, and they mean different things to the
  // caller: one is fixable by confirming an address, the other is not fixable
  // by the caller at all. The service decided; this translates.
  if (!result.ok) {
    return result.reason === "EMAIL_UNVERIFIED" ? emailUnverified() : forbidden();
  }

  return json(result.value, 201);
}
