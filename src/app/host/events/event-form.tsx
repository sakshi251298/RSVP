import { Button } from "@/components/ui/button";
import { instantToZonedWallClock } from "@/domain/reminder-window";
import { editableDescription } from "@/domain/rich-text";
import type { EventView } from "@/services/events";
import { Field } from "../families/fields";
import { DescriptionField } from "./description-field";
import { FieldError, SelectField, errorId, fieldAria } from "./fields";
import { timeZoneNames } from "./time-zones";

/**
 * The create and edit form — one component, because they are the same form.
 *
 * A plain `<form action={...}>` with native inputs and no `onSubmit`: it posts
 * with JavaScript turned off or still arriving, as every other host form in
 * this app does.
 *
 * ## Times
 *
 * The three date boxes are `datetime-local`, so they carry a wall clock with
 * no offset in it, and the zone `<select>` beside them is what gives that wall
 * clock a meaning. Nothing on this page reads the browser's zone. On an edit,
 * each box is filled with the instant rendered back into the event's own zone,
 * so a host in Chicago editing a London event sees London's clock — the time
 * they typed, not the time it is where they are sitting.
 */

/** What each field's refusal says, keyed by the name the action reports. */
const MESSAGES: Record<string, string> = {
  title: "An event needs a title.",
  timezone: "Choose the time zone the event's dates are in.",
  startsAt: "That start time could not be read. Use the date picker.",
  endsAt: "The event cannot end before it starts.",
  rsvpDeadline: "The RSVP deadline must not be after the event starts.",
  location: "That location is too long.",
  maxPartySize: "A maximum party size is a whole number, from 1 to 1000.",
  description:
    "That description is too long. 5000 characters of text is the limit — the formatting does not count towards it.",
  themeColor:
    "A colour is six hex digits, like #a21caf. Named colours are not accepted.",
};

function Message({ field, on }: { field: string; on: string | null }) {
  if (on !== field) return null;
  return <FieldError id={errorId(field)}>{MESSAGES[field]}</FieldError>;
}

/** An instant as the event's own clock reads it, for a `datetime-local` box. */
function wallClock(instant: Date | null, timezone: string): string | undefined {
  if (instant === null) return undefined;
  return instantToZonedWallClock(instant, timezone);
}

export function EventForm({
  action,
  event,
  error,
  submitLabel,
}: {
  action: (data: FormData) => Promise<void>;
  /** The event being edited, or absent when one is being created. */
  event?: EventView;
  /** The field the host got wrong, from `?error=`. */
  error: string | null;
  submitLabel: string;
}) {
  const zone = event?.timezone ?? null;
  /**
   * The description box is filled from the column, which holds either prose or
   * sanitised markup. `editableDescription` says which of the two it is, and
   * takes our own marker off so the host never has to look at it.
   */
  const description = editableDescription(event?.description);

  return (
    <form action={action} className="flex flex-col gap-5">
      {event ? <input type="hidden" name="eventId" value={event.id} /> : null}

      <div className="flex flex-col gap-1.5">
        <Field
          label="Title"
          name="title"
          {...fieldAria("title", error, { hint: true })}
          required
          maxLength={200}
          autoComplete="off"
          placeholder="Diwali at ours"
          defaultValue={event?.title ?? ""}
          hint="What the invitation will be headed with."
        />
        <Message field="title" on={error} />
      </div>

      <div className="flex flex-col gap-1.5">
        <SelectField
          label="Time zone"
          name="timezone"
          {...fieldAria("timezone", error, { hint: true })}
          required
          options={timeZoneNames()}
          placeholder="Choose a time zone"
          value={zone}
          hint="The zone the times below are in, and the one every deadline and reminder is judged in. It is never guessed from your browser — a host in Chicago can hold an event in London."
        />
        <Message field="timezone" on={error} />
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Field
            label="Starts"
            name="startsAt"
            {...fieldAria("startsAt", error, { hint: true })}
            type="datetime-local"
            defaultValue={wallClock(event?.startsAt ?? null, event?.timezone ?? "UTC")}
            hint="The event's own clock, in the zone above."
          />
          <Message field="startsAt" on={error} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Field
            label="Ends (optional)"
            name="endsAt"
            {...fieldAria("endsAt", error, { hint: true })}
            type="datetime-local"
            defaultValue={wallClock(event?.endsAt ?? null, event?.timezone ?? "UTC")}
            hint="Leave blank if you would rather not say."
          />
          <Message field="endsAt" on={error} />
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <Field
          label="Location (optional)"
          name="location"
          {...fieldAria("location", error)}
          maxLength={500}
          autoComplete="off"
          placeholder="14 Oak Street"
          defaultValue={event?.location ?? ""}
        />
        <Message field="location" on={error} />
      </div>

      {/*
        The one field on this form whose value is rendered to people who have
        no account, so it is also the only one sanitised twice — see
        `domain/rich-text`. The editor is a client component, because a WYSIWYG
        cannot be anything else; the textarea inside it is not, and that
        textarea is what posts.
      */}
      <div className="flex flex-col gap-1.5">
        <DescriptionField
          defaultBody={description.body}
          defaultFormat={description.format}
          errorMessageId={
            error === "description" ? errorId("description") : undefined
          }
        />
        <Message field="description" on={error} />
      </div>

      <div className="grid gap-5 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <Field
            label="RSVP deadline (optional)"
            name="rsvpDeadline"
            {...fieldAria("rsvpDeadline", error, { hint: true })}
            type="datetime-local"
            defaultValue={wallClock(
              event?.rsvpDeadline ?? null,
              event?.timezone ?? "UTC",
            )}
            hint="Judged in the event's zone. Leave blank and answers stay open."
          />
          <Message field="rsvpDeadline" on={error} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Field
            label="Largest party (optional)"
            name="maxPartySize"
            {...fieldAria("maxPartySize", error, { hint: true })}
            type="number"
            min={1}
            max={1000}
            step={1}
            inputMode="numeric"
            defaultValue={
              event?.maxPartySize === null || event?.maxPartySize === undefined
                ? ""
                : String(event.maxPartySize)
            }
            hint="How many people one household may bring."
          />
          <Message field="maxPartySize" on={error} />
        </div>
      </div>

      {/*
        A text box rather than `<input type="color">`: a colour input always
        submits a value — black, if the host never touched it — so there is no
        way to say "no colour", and the theme is genuinely optional. The six
        hex digits are also the exact grammar `lib/event-theme` accepts.
      */}
      <div className="flex flex-col gap-1.5">
        <Field
          label="Accent colour (optional)"
          name="themeColor"
          {...fieldAria("themeColor", error, { hint: true })}
          maxLength={7}
          autoComplete="off"
          spellCheck={false}
          pattern="#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})"
          placeholder="#a21caf"
          defaultValue={event?.themeColor ?? ""}
          hint="Six hex digits, like #a21caf. It tints the buttons on your invitation; leave it blank for the standard colour."
        />
        <Message field="themeColor" on={error} />
      </div>

      <div>
        <Button type="submit">{submitLabel}</Button>
      </div>
    </form>
  );
}
