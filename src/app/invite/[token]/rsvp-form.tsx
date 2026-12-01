"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

/**
 * The response form.
 *
 * **It is a plain `<form method="post">`.** Nothing here calls `fetch` and
 * nothing here calls `preventDefault`. The submission is the browser's, the
 * target is the route handler at `./respond`, and the answer lands whether or
 * not this component's JavaScript ever arrives — which, on the one page a
 * guest ever sees, opened from an email client or a locked-down browser, is
 * not a nicety. The confirmation and every refusal are rendered by the page
 * the handler redirects back to, so there is one submission path and one set
 * of words per outcome rather than two of each, drifting apart.
 *
 * What the JavaScript adds is only ever *reaction*: the party-size and name
 * fields fold away when the answer is no, the name rows follow the number, and
 * the button shows that something is happening. Turn it off and all three
 * degrade into "every field is visible", which submits correctly.
 *
 * It validates nothing. It used to repeat the domain's checks so a guest heard
 * about a mistake without a round trip; now that the round trip is the only
 * path, a second copy of the rules could only disagree with the real one.
 * `domain/rsvp-validation` decides and `./messages` says it in words.
 */

export interface RsvpFormProps {
  token: string;
  /** Names already known for the household, used to pre-fill the attendee rows. */
  householdMembers: string[];
  maxPartySize: number | null;
  /** True for a general-link arrival: nobody listed them, so ask who they are. */
  askHouseholdName: boolean;
  currentResponse: {
    status: "YES" | "NO" | "MAYBE";
    partySize: number | null;
    message: string | null;
    attendeeNames: string[];
  } | null;
}

type Choice = "YES" | "NO" | "MAYBE" | "";

const CHOICES: { value: Exclude<Choice, "">; label: string }[] = [
  { value: "YES", label: "Yes, we'll be there" },
  { value: "NO", label: "No, we can't make it" },
  { value: "MAYBE", label: "Maybe" },
];

/** Keep the name rows and the party size in step as the guest changes either. */
function resize(names: string[], size: number, known: string[]): string[] {
  const next = names.slice(0, Math.max(size, 0));
  while (next.length < size) next.push(known[next.length] ?? "");
  return next;
}

/**
 * One field treatment, shared by the text inputs, the native select and the
 * textarea, so they are the same object in three shapes. Every value in it is
 * a token: `border-input`, `bg-card`, `ring-ring`, the radius and type scales.
 * `text-base` is load-bearing on iOS — anything smaller and Safari zooms the
 * page on focus, which on this page means a guest fighting the viewport.
 */
const FIELD =
  "w-full rounded-md border border-input bg-card px-3 py-2 text-base text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

export function RsvpForm({
  token,
  householdMembers,
  maxPartySize,
  askHouseholdName,
  currentResponse,
}: RsvpFormProps) {
  const initialSize =
    currentResponse?.partySize ?? (householdMembers.length || 1);

  const [status, setStatus] = useState<Choice>(currentResponse?.status ?? "");
  const [partySize, setPartySize] = useState<string>(String(initialSize));
  const [names, setNames] = useState<string[]>(
    currentResponse?.attendeeNames.length
      ? currentResponse.attendeeNames
      : resize([], initialSize, householdMembers),
  );
  const [sending, setSending] = useState(false);

  const showParty = status !== "NO";

  function changeSize(raw: string) {
    setPartySize(raw);
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 50) {
      setNames((current) => resize(current, parsed, householdMembers));
    }
  }

  /**
   * A bounded list is a better control on a phone than a number spinner, so
   * when the host has set a maximum the question becomes a select — a
   * **native** one.
   *
   * shadcn's Select is Radix: it draws a listbox out of divs and keeps a
   * hidden input in step with JavaScript, so with scripting off it submits
   * nothing at all. That is the entire reason this form is shaped the way it
   * is, so the component library does not get to supply this one control.
   *
   * Zero is deliberately not an option — "not sure yet" is blank, which the
   * domain reads as null, and a no is the no. An existing answer larger than a
   * since-lowered maximum keeps an option of its own so the field still shows
   * the truth; the server refuses it on submit, and says why.
   */
  const sizeOptions =
    maxPartySize === null
      ? null
      : Array.from({ length: maxPartySize }, (_, i) => i + 1).concat(
          currentResponse?.partySize && currentResponse.partySize > maxPartySize
            ? [currentResponse.partySize]
            : [],
        );

  return (
    <form
      method="post"
      action={`/invite/${encodeURIComponent(token)}/respond`}
      /*
       * No `preventDefault`. This only records that a submission is under way,
       * so the button can say so and stop taking clicks; the browser carries
       * on and posts. With scripting off it never runs, the button is never
       * disabled, and a double post is harmless anyway — the write is an upsert
       * keyed on (event, household), so a second one replaces the first rather
       * than adding to it.
       */
      onSubmit={() => setSending(true)}
      className="rounded-lg border border-border bg-card p-5 text-card-foreground shadow-sm sm:p-7"
    >
      <h2 className="text-lg font-semibold">Your response</h2>

      <fieldset className="mt-6">
        <legend className="font-medium">Are you coming?</legend>
        <div className="mt-2 grid gap-2">
          {CHOICES.map((choice) => (
            <label
              key={choice.value}
              /*
               * `choice` is the class the 44px floor in `./styles` keys off.
               * The whole row is the tap target, not the dial inside it.
               */
              className={`choice flex cursor-pointer items-center gap-3 rounded-md border px-3 py-2 font-medium transition-colors ${
                status === choice.value
                  ? "border-primary bg-primary/10"
                  : "border-input bg-card hover:bg-accent"
              }`}
            >
              <input
                type="radio"
                name="status"
                value={choice.value}
                checked={status === choice.value}
                onChange={() => setStatus(choice.value)}
                className="size-5"
              />
              {choice.label}
            </label>
          ))}
        </div>
      </fieldset>

      {askHouseholdName ? (
        <fieldset className="mt-6">
          <label htmlFor="householdName" className="block font-medium">
            Your household
          </label>
          <span className="mt-1 block text-sm text-muted-foreground">
            How should the host see you on the guest list?
          </span>
          <input
            id="householdName"
            name="householdName"
            type="text"
            maxLength={200}
            placeholder="The Okonkwo family"
            className={`mt-2 ${FIELD}`}
          />
        </fieldset>
      ) : null}

      {showParty ? (
        <>
          <fieldset className="mt-6">
            <label htmlFor="partySize" className="block font-medium">
              How many people are coming, including yourself?
            </label>
            <span className="mt-1 block text-sm text-muted-foreground">
              Count every person from your household who will attend, including
              yourself. A household of four enters 4.
              {maxPartySize === null
                ? null
                : ` This event allows up to ${maxPartySize} per household.`}
            </span>
            {sizeOptions ? (
              <select
                id="partySize"
                name="partySize"
                value={partySize}
                onChange={(e) => changeSize(e.target.value)}
                className={`mt-2 ${FIELD}`}
              >
                <option value="">Not sure yet</option>
                {sizeOptions.map((size) => (
                  <option key={size} value={String(size)}>
                    {size} {size === 1 ? "person" : "people"}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id="partySize"
                name="partySize"
                type="number"
                inputMode="numeric"
                min={1}
                value={partySize}
                onChange={(e) => changeSize(e.target.value)}
                className={`mt-2 ${FIELD}`}
              />
            )}
          </fieldset>

          <fieldset className="mt-6">
            <legend className="font-medium">Who is coming?</legend>
            <span className="mt-1 block text-sm text-muted-foreground">
              One name per person. Leave them all blank if you would rather not
              say — but if you list any, list as many as the number above.
            </span>
            <div className="mt-2 grid gap-2">
              {names.map((name, index) => (
                // The rows are positional — row 2 is "the second person" — so
                // the index is the identity here, not a stand-in for one.
                // eslint-disable-next-line react/no-array-index-key
                <input
                  key={index}
                  type="text"
                  name="attendeeName"
                  maxLength={200}
                  aria-label={`Name of person ${index + 1}`}
                  value={name}
                  onChange={(e) =>
                    setNames((current) =>
                      current.map((n, i) => (i === index ? e.target.value : n)),
                    )
                  }
                  className={FIELD}
                />
              ))}
            </div>
          </fieldset>
        </>
      ) : null}

      <fieldset className="mt-6">
        <label htmlFor="message" className="block font-medium">
          A message for the host
        </label>
        <span className="mt-1 block text-sm text-muted-foreground">
          Optional — allergies, timing, anything.
        </span>
        <textarea
          id="message"
          name="message"
          rows={3}
          maxLength={2000}
          defaultValue={currentResponse?.message ?? ""}
          className={`mt-2 min-h-24 ${FIELD}`}
        />
      </fieldset>

      <Button type="submit" disabled={sending} className="mt-7 w-full text-base">
        {sending
          ? "Sending…"
          : currentResponse
            ? "Update our answer"
            : "Send our answer"}
      </Button>
    </form>
  );
}
