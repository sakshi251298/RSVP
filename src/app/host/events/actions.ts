"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { currentUserFromCookieStore } from "@/auth/session-cookie";
import { isUuid } from "@/lib/http";
import { parseThemeColor } from "@/lib/event-theme";
import { isValidTimeZone } from "@/domain/timezone";
import { zonedWallClockToInstant } from "@/domain/deadline";
import {
  descriptionText,
  storedDescription,
  type DescriptionFormat,
} from "@/domain/rich-text";
import { createEvent, updateEvent, type EventInput } from "@/services/events";

/**
 * Everything the event screens write.
 *
 * Server actions rather than `fetch` to the JSON API, for the same two reasons
 * the household screens give (see `../families/actions.ts`): the API's write
 * endpoints take a bearer token and deliberately refuse the session cookie, and
 * a `<form action={...}>` with no `onSubmit` submits with JavaScript turned off
 * or still arriving. Creating an event must not depend on a bundle having
 * landed.
 *
 * Every action re-reads the caller from the `HttpOnly` cookie and hands that id
 * to the service, which scopes its own query by host. No action trusts an event
 * id out of the form as proof of anything: an id that is not the caller's comes
 * back missing, exactly as the API reports it.
 *
 * ## Times
 *
 * The browser sends a wall clock — "2027-11-08T18:00" — and the zone the host
 * chose from the form turns it into an instant. The zone is never inferred
 * from the browser: every deadline in this product is evaluated in the event's
 * own zone and the reminder sweep schedules against it, so a host in Chicago
 * creating an event in London has to be able to say London, and nothing may
 * quietly decide otherwise on their behalf.
 */

const EVENTS = "/host/events";
const newPath = `${EVENTS}/new`;
const editPath = (id: string) => `${EVENTS}/${id}/edit`;

/** Who is calling; a signed-out caller is sent to sign in and writes nothing. */
async function callerOr(next: string): Promise<{ id: string }> {
  const user = await currentUserFromCookieStore();
  if (!user) redirect(`/signin?next=${encodeURIComponent(next)}`);
  return user;
}

const title = z.string().trim().min(1).max(200);
const location = z.string().trim().min(1).max(500);

/**
 * An optional text box as a browser sends it: absent, or present and empty
 * because the host left it blank. Blank means "no value", not the empty
 * string — an event with no location has `null`.
 */
function optional(value: FormDataEntryValue | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/** The fields an event form submits, or the first one that is not usable. */
type Read<T> = { ok: true; value: T } | { ok: false; field: string };

/**
 * A wall clock in the chosen zone, as an instant — or the field's name.
 *
 * `zonedWallClockToInstant` is strict about the shape and throws on anything
 * else, which is what a hand-typed date in a browser without `datetime-local`
 * support arrives as.
 */
function readInstant(
  value: FormDataEntryValue | null,
  timezone: string,
  field: string,
): Read<Date | null> {
  const wallClock = optional(value);
  if (wallClock === null) return { ok: true, value: null };
  try {
    return { ok: true, value: zonedWallClockToInstant(wallClock, timezone) };
  } catch {
    return { ok: false, field };
  }
}

function readEvent(data: FormData): Read<EventInput> {
  const parsedTitle = title.safeParse(data.get("title"));
  if (!parsedTitle.success) return { ok: false, field: "title" };

  // The zone comes first because every other date on the form is read through
  // it. A form that lost the zone cannot be interpreted at all, so it is a
  // refusal rather than a fallback to UTC.
  const timezone = optional(data.get("timezone"));
  if (timezone === null || !isValidTimeZone(timezone)) {
    return { ok: false, field: "timezone" };
  }

  const startsAt = readInstant(data.get("startsAt"), timezone, "startsAt");
  if (!startsAt.ok) return startsAt;
  const endsAt = readInstant(data.get("endsAt"), timezone, "endsAt");
  if (!endsAt.ok) return endsAt;
  const rsvpDeadline = readInstant(
    data.get("rsvpDeadline"),
    timezone,
    "rsvpDeadline",
  );
  if (!rsvpDeadline.ok) return rsvpDeadline;

  const where = optional(data.get("location"));
  if (where !== null && !location.safeParse(where).success) {
    return { ok: false, field: "location" };
  }

  /**
   * The description, sanitised before it is anywhere near the column.
   *
   * `descriptionFormat` is the form saying which box the host used: the editor
   * sets `html`, and a form with no JavaScript — or one that lost the field —
   * is `text`. A crafted post can claim `html` for anything, which buys it
   * nothing: claiming `html` only means the value goes through the allow-list.
   * The dangerous direction, a value claiming to be plain text and then
   * rendered as HTML, does not exist — plain text is escaped on display.
   *
   * The limit is measured against the host's words rather than against the
   * stored string, so a description is never refused for the tags the editor
   * wrapped it in. 5000 is the limit the JSON API states for this column.
   */
  const format: DescriptionFormat =
    data.get("descriptionFormat") === "html" ? "html" : "text";
  const typedDescription = data.get("description");
  const description = storedDescription(
    typeof typedDescription === "string" ? typedDescription : null,
    format,
  );
  if (descriptionText(description).length > 5000) {
    return { ok: false, field: "description" };
  }

  const size = optional(data.get("maxPartySize"));
  const maxPartySize =
    size === null
      ? null
      : z.coerce.number().int().min(1).max(1000).safeParse(size);
  if (maxPartySize !== null && !maxPartySize.success) {
    return { ok: false, field: "maxPartySize" };
  }

  /**
   * The colour is normalised by the same function that will read it back, so
   * what is stored is exactly what the invitation page paints with. Anything
   * `parseThemeColor` does not recognise is a refusal, not a silent null: a
   * host who typed `rebeccapurple` and was told nothing would go looking for
   * their colour on the invitation and not find it.
   */
  const typedColour = optional(data.get("themeColor"));
  const themeColor = typedColour === null ? null : parseThemeColor(typedColour);
  if (typedColour !== null && themeColor === null) {
    return { ok: false, field: "themeColor" };
  }

  // Ordering is judged on the three dates together. The service checks it too,
  // on the event as it will be after a partial edit; this check is here so the
  // host is told which box to fix.
  if (
    startsAt.value &&
    rsvpDeadline.value &&
    rsvpDeadline.value > startsAt.value
  ) {
    return { ok: false, field: "rsvpDeadline" };
  }
  if (startsAt.value && endsAt.value && endsAt.value < startsAt.value) {
    return { ok: false, field: "endsAt" };
  }

  return {
    ok: true,
    value: {
      title: parsedTitle.data,
      timezone,
      startsAt: startsAt.value,
      endsAt: endsAt.value,
      rsvpDeadline: rsvpDeadline.value,
      location: where,
      description,
      maxPartySize: maxPartySize === null ? null : maxPartySize.data,
      themeColor,
    },
  };
}

/** An event id out of a form, checked before it reaches a `uuid` column. */
function eventId(data: FormData): string {
  const value = data.get("eventId");
  if (typeof value !== "string" || !isUuid(value)) redirect(EVENTS);
  return value;
}

/**
 * A new event is always a draft. The host publishes it deliberately, because
 * publishing is what lets households be invited and answers be taken, and
 * nobody should discover they have done that by filling in a form.
 */
export async function createEventAction(data: FormData): Promise<void> {
  const user = await callerOr(newPath);

  const fields = readEvent(data);
  if (!fields.ok) redirect(`${newPath}?error=${fields.field}`);

  const created = await createEvent(user.id, { ...fields.value, status: "DRAFT" });
  if (!created.ok) {
    // Either gate can refuse, and they are different problems, so they are not
    // collapsed into one message. Nothing the host typed is at fault in either
    // case, so the form is not blamed.
    //
    //   unverified — the address has not been proved. The general link is
    //     issued at creation and is shareable the moment it exists, so the
    //     gate sits in front of the insert. Fixable by the host, and the
    //     notice says how.
    //   forbidden — the role does not permit hosting. No role in this app
    //     refuses that today, so this is unreachable rather than neglected.
    redirect(
      `${newPath}?error=${
        created.reason === "EMAIL_UNVERIFIED" ? "unverified" : "forbidden"
      }`,
    );
  }

  redirect(`${editPath(created.value.id)}?saved=1`);
}

/**
 * Change an event. The form carries every field it showed, so a box the host
 * emptied is cleared rather than left at its old value — which is why the
 * patch names them all, `null` included.
 */
export async function updateEventAction(data: FormData): Promise<void> {
  const id = eventId(data);
  const user = await callerOr(editPath(id));

  const fields = readEvent(data);
  if (!fields.ok) redirect(`${editPath(id)}?error=${fields.field}`);

  const result = await updateEvent(id, user.id, fields.value);
  if (!result.ok) {
    if (result.reason === "INVALID_DATES") {
      // `readEvent` already checked the ordering of the three dates this form
      // submits, so this is the service judging the event as it will be after
      // a field the form did not carry. Which of the two orderings failed is
      // in the message; the host is sent to the box that can fix it.
      const field = result.message.includes("deadline")
        ? "rsvpDeadline"
        : "endsAt";
      redirect(`${editPath(id)}?error=${field}`);
    }
    redirect(`${EVENTS}?error=missing`);
  }

  redirect(`${editPath(id)}?saved=1`);
}

/**
 * Publish a draft: this is the moment the event becomes something households
 * can be invited to and can answer.
 */
export async function publishEventAction(data: FormData): Promise<void> {
  const id = eventId(data);
  const user = await callerOr(editPath(id));

  const result = await updateEvent(id, user.id, { status: "PUBLISHED" });
  if (!result.ok) redirect(`${EVENTS}?error=missing`);

  redirect(`${EVENTS}?published=1`);
}

/**
 * Cancel an event.
 *
 * A status, not a deletion: the event stays, so everybody already invited can
 * open their link and read that it is off, and the host keeps the guest list.
 * It is reversible — an event that was called off and is back on is an
 * ordinary thing to happen — which is why the page offers republishing after
 * it and nothing here destroys anything.
 */
export async function cancelEventAction(data: FormData): Promise<void> {
  const id = eventId(data);
  const user = await callerOr(editPath(id));

  const result = await updateEvent(id, user.id, { status: "CANCELLED" });
  if (!result.ok) redirect(`${EVENTS}?error=missing`);

  redirect(`${EVENTS}?cancelled=1`);
}
