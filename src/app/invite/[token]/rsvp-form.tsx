"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";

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
 *
 * ## Two questions, not one
 *
 * Since KAN-44 this form asks one of two things, decided by `answerShape`:
 *
 *   - a **listed household** answers person by person, because its people are
 *     known. The main member is shown a row for everybody and may answer for
 *     all of them in one submission; anybody else is shown their own row and
 *     only their own, which is also all their credential can write. There is
 *     no party-size field at all, because there is nothing for a number to
 *     mean when the people are named.
 *   - an **unlisted guest** from the event's general link has nobody to name,
 *     so they get the number-and-names form, unchanged.
 *
 * Both post to the same handler. The per-person answers go as one field per
 * member, named `attendance:<memberId>`, which is a plain radio group per row
 * and therefore works with scripting off like everything else here.
 */

export interface MemberRow {
  memberId: string;
  name: string;
  isPrimary: boolean;
  status: "YES" | "NO" | "MAYBE" | null;
}

export interface RsvpFormProps {
  token: string;
  /**
   * Which question this form asks. `PER_MEMBER` asks about named people — one
   * answer each, which is the household's real answer since KAN-44.
   * `PARTY_SIZE` asks an unlisted guest how many they bring, because they have
   * no people to name.
   */
  answerShape: "PER_MEMBER" | "PARTY_SIZE";
  /** The household's people and their own answers. Empty for an unlisted guest. */
  members: MemberRow[];
  /** Who holds this link, when it is a member's. */
  viewer: { memberId: string; name: string; isPrimary: boolean } | null;
  /** Names already known for the household, used to pre-fill the attendee rows. */
  householdMembers: string[];
  maxPartySize: number | null;
  /** True for a general-link arrival: nobody listed them, so ask who they are. */
  askHouseholdName: boolean;
  /**
   * The refusal code from the query string, if the last submission was
   * refused, and the id of the element that says so in words.
   *
   * The form renders no message — there is one sentence per outcome and the
   * page owns it (`./messages`). All it does with these is mark the field the
   * refusal is about as invalid and point it at that sentence, so a guest who
   * cannot see the red box still learns which of four fields to go back to.
   */
  errorCode?: string | null;
  errorMessageId?: string;
  currentResponse: {
    status: "YES" | "NO" | "MAYBE";
    partySize: number | null;
    message: string | null;
    attendeeNames: string[];
  } | null;
}

/**
 * Which field a refusal is about. The codes are the domain's own; anything not
 * listed belongs to no single field, which is the honest answer for an
 * unreadable body or a rate limit.
 */
const ERROR_FIELD: Record<string, "status" | "partySize" | "attendees"> = {
  STATUS_REQUIRED: "status",
  PARTY_SIZE_REQUIRED: "partySize",
  PARTY_SIZE_TOO_SMALL: "partySize",
  PARTY_SIZE_NOT_ZERO: "partySize",
  PARTY_SIZE_ABOVE_MAXIMUM: "partySize",
  ATTENDEE_NAMES_INCONSISTENT: "attendees",
};

type Choice = "YES" | "NO" | "MAYBE" | "";

const BADGE_TONE = {
  YES: "success",
  NO: "destructive",
  MAYBE: "warning",
} as const;

/**
 * The three answers, in the household's voice and in one person's.
 *
 * Two sets rather than one, because "Yes, we'll be there" against a named
 * child's row is the wrong sentence — it is the old model's sentence, and this
 * form is the first place a guest would read it.
 */
const CHOICES: { value: Exclude<Choice, "">; label: string }[] = [
  { value: "YES", label: "Yes, we'll be there" },
  { value: "NO", label: "No, we can't make it" },
  { value: "MAYBE", label: "Maybe" },
];

const PERSON_CHOICES: { value: Exclude<Choice, "">; label: string }[] = [
  { value: "YES", label: "Coming" },
  { value: "NO", label: "Not coming" },
  { value: "MAYBE", label: "Maybe" },
];

const PERSON_LABEL: Record<Exclude<Choice, "">, string> = {
  YES: "Coming",
  NO: "Not coming",
  MAYBE: "Maybe",
};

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

/**
 * One radio group of three answers.
 *
 * Extracted because there are now between one and however-many-members of
 * them on a page, and because the tap-target floor, the focus ring and the
 * chosen-answer border are not things to have two copies of. `name` is what
 * decides whose answer it is: `status` for the single question, or
 * `attendance:<memberId>` for a person's row.
 */
function ChoiceGroup({
  name,
  legend,
  helpId,
  help,
  choices,
  value,
  onChange,
  aria,
}: {
  name: string;
  legend: string;
  helpId: string;
  help: string;
  choices: { value: Exclude<Choice, "">; label: string }[];
  value: Choice;
  onChange: (next: Exclude<Choice, "">) => void;
  aria: Record<string, unknown>;
}) {
  return (
    <fieldset className="mt-6" {...aria}>
      <legend className="font-medium">{legend}</legend>
      <span id={helpId} className="sr-only">
        {help}
      </span>
      <div className="mt-2 grid gap-2">
        {choices.map((choice) => (
          <label
            key={choice.value}
            /*
             * `choice` is the class the 44px floor and the focus ring in
             * `./styles` key off. The whole row is the tap target and the
             * whole row lights up, not the dial inside it.
             */
            className={`choice flex cursor-pointer items-center gap-3 rounded-md border px-3 py-2 font-medium transition-colors ${
              value === choice.value
                ? /*
                   * `accent-safe`, not `primary`: this border is how a guest
                   * sees which answer is chosen, so it is a state indicator
                   * and needs 3:1 against the card whatever colour the host
                   * picked. The tint behind it is a fill and can stay the
                   * host's own. See `lib/event-theme`.
                   */
                  "border-accent-safe bg-primary/10"
                : "border-input bg-card hover:bg-accent"
            }`}
          >
            <input
              type="radio"
              name={name}
              value={choice.value}
              checked={value === choice.value}
              onChange={() => onChange(choice.value)}
              className="size-5"
            />
            {choice.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function RsvpForm({
  token,
  answerShape,
  members,
  viewer,
  householdMembers,
  maxPartySize,
  askHouseholdName,
  errorCode,
  errorMessageId,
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

  /**
   * Which people this form asks about. The main member is asked about
   * everybody — "accept for all four" in one submission — and anybody else
   * about themselves alone, which is also the only thing their credential can
   * write. A row for somebody they cannot answer for would be a control the
   * server refuses.
   */
  const asked: MemberRow[] =
    answerShape !== "PER_MEMBER"
      ? []
      : viewer?.isPrimary
        ? members
        : members.filter((m) => m.memberId === viewer?.memberId);

  /**
   * The people this form is *not* asking about — shown, never editable. For a
   * member answering only for themselves that is everybody else, and the page
   * says why in a sentence rather than rendering controls the server refuses.
   */
  const shownOnly: MemberRow[] =
    answerShape !== "PER_MEMBER" || viewer?.isPrimary
      ? []
      : members.filter((m) => m.memberId !== viewer?.memberId);
  const mainMember = members.find((m) => m.isPrimary);
  const answeredCount = members.filter((m) => m.status !== null).length;

  const [answers, setAnswers] = useState<Record<string, Choice>>(() =>
    Object.fromEntries(asked.map((m) => [m.memberId, m.status ?? ""])),
  );

  const perMember = answerShape === "PER_MEMBER";
  const showParty = !perMember && status !== "NO";

  /**
   * The field the refusal is about, and the two attributes that say so.
   *
   * `aria-describedby` points at the sentence the page already rendered rather
   * than at a copy, so there is one set of words per outcome here too.
   */
  const faulty = errorCode ? ERROR_FIELD[errorCode] : undefined;

  /**
   * The ARIA for one field: its own help text, plus the refusal when the
   * refusal is about this field. Both ids go into one `aria-describedby`,
   * because a second attribute would silently replace the first.
   */
  function fieldAria(
    field: "status" | "partySize" | "attendees" | "householdName" | "message",
    helpId: string,
  ) {
    const broken = faulty === field;
    const ids = [helpId, broken && errorMessageId ? errorMessageId : null]
      .filter(Boolean)
      .join(" ");
    return {
      "aria-describedby": ids,
      ...(broken ? { "aria-invalid": true as const } : {}),
    };
  }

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

      {perMember && answeredCount > 0 ? (
        /*
          The normal case a day after invitations go out: some answered, some
          have not. Said once, in words, above the people it is about.
        */
        <p className="mt-2 text-sm text-muted-foreground">
          {answeredCount === members.length
            ? "Everyone in your household has answered."
            : `${answeredCount} of ${members.length} have answered.`}{" "}
          Each person&apos;s latest answer is the one that counts.
        </p>
      ) : null}

      {perMember && viewer?.isPrimary && asked.length > 1 ? (
        /*
          One tap, not four. A submit button with a name and a value, so it is
          a plain POST like everything else here; the handler expands it to the
          household. It is deliberately not disabled while sending — a disabled
          submitter is dropped from the post, and this one carries the answer.
        */
        <div className="mt-5">
          {/*
            The form's default button. Pressing Enter on a radio submits with
            the *first* submit button in the document, and without this that
            would be the one below — a guest tabbing through the rows and
            pressing Enter would say yes for the whole household. This one
            carries no name, so it posts exactly what is on screen.
          */}
          <button
            type="submit"
            tabIndex={-1}
            aria-hidden="true"
            className="sr-only"
          />
          <Button
            type="submit"
            name="everyone"
            value="YES"
            className="w-full text-base"
          >
            {`Yes, all ${asked.length} of us are coming`}
          </Button>
          <p className="mt-2 text-sm text-muted-foreground">
            Or answer for each person below.
          </p>
        </div>
      ) : null}

      {/*
        A `fieldset` is for a group of controls that needs one name; its
        `legend` is that name. The three single-field questions below used to be
        fieldsets too, which gave a screen reader an unnamed group around each
        one — "group, group, group" — so they are plain blocks now and only the
        genuine groups, the answers and the names, are fieldsets.

        One group per person for a listed household. The legend is the person's
        name, which is what makes a column of identical radio dials readable
        aloud: "Aarav Patel, Coming, Not coming, Maybe".
      */}
      {perMember ? (
        asked.map((member, index) => (
          <ChoiceGroup
            key={member.memberId}
            name={`attendance:${member.memberId}`}
            legend={
              member.memberId === viewer?.memberId
                ? `${member.name} (you)`
                : member.name
            }
            helpId={`status-help-${member.memberId}`}
            help={
              member.memberId === viewer?.memberId
                ? "Choose one. This is your own answer."
                : `Choose one for ${member.name}. They can change it themselves from their own link.`
            }
            choices={PERSON_CHOICES}
            value={answers[member.memberId] ?? ""}
            onChange={(next) =>
              setAnswers((current) => ({ ...current, [member.memberId]: next }))
            }
            /*
              The refusal is about the answers as a whole — nobody chosen —
              so it is pointed at from the first group rather than from all of
              them, which would read it out once per person.
            */
            aria={
              index === 0
                ? fieldAria("status", `status-help-${member.memberId}`)
                : { "aria-describedby": `status-help-${member.memberId}` }
            }
          />
        ))
      ) : (
        <ChoiceGroup
          name="status"
          legend="Are you coming?"
          helpId="status-help"
          help="Choose one, for everyone you are bringing."
          choices={CHOICES}
          value={status}
          onChange={setStatus}
          aria={fieldAria("status", "status-help")}
        />
      )}

      {shownOnly.length > 0 ? (
        <section aria-labelledby="others-heading" className="mt-6">
          <h3 id="others-heading" className="font-medium">
            Everyone else in your household
          </h3>
          <p id="others-why" className="mt-1 text-sm text-muted-foreground">
            {mainMember
              ? `Only ${mainMember.name} can answer for everyone. `
              : "Only the first person in your household can answer for everyone. "}
            You can set your own answer above — theirs they set themselves, from
            their own link.
          </p>
          <ul className="mt-2 flex list-none flex-col gap-2 p-0">
            {shownOnly.map((member) => (
              <li
                key={member.memberId}
                className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted px-3 py-2"
              >
                <span className="font-medium">{member.name}</span>
                {member.status ? (
                  <Badge variant={BADGE_TONE[member.status]}>
                    {PERSON_LABEL[member.status]}
                  </Badge>
                ) : (
                  <span className="text-sm text-muted-foreground">
                    Not answered yet
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {askHouseholdName ? (
        <div className="mt-6">
          <label htmlFor="householdName" className="block font-medium">
            Your household
          </label>
          <span
            id="householdName-help"
            className="mt-1 block text-sm text-muted-foreground"
          >
            How should the host see you on the guest list?
          </span>
          <input
            id="householdName"
            name="householdName"
            type="text"
            maxLength={200}
            placeholder="The Okonkwo family"
            className={`mt-2 ${FIELD}`}
            {...fieldAria("householdName", "householdName-help")}
          />
        </div>
      ) : null}

      {showParty ? (
        <>
          <div className="mt-6">
            <label htmlFor="partySize" className="block font-medium">
              How many people are coming, including yourself?
            </label>
            {/*
              Associated with the field rather than merely sitting above it.
              "including yourself" is the sentence the whole party-size rule
              rests on, and a guest who hears the label without it has not been
              told the thing that matters.
            */}
            <span
              id="partySize-help"
              className="mt-1 block text-sm text-muted-foreground"
            >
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
                {...fieldAria("partySize", "partySize-help")}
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
                {...fieldAria("partySize", "partySize-help")}
              />
            )}
          </div>

          <fieldset className="mt-6" {...fieldAria("attendees", "names-help")}>
            <legend className="font-medium">Who is coming?</legend>
            <span
              id="names-help"
              className="mt-1 block text-sm text-muted-foreground"
            >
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

      <div className="mt-6">
        <label htmlFor="message" className="block font-medium">
          A message for the host
        </label>
        <span
          id="message-help"
          className="mt-1 block text-sm text-muted-foreground"
        >
          Optional — allergies, timing, anything.
        </span>
        <textarea
          id="message"
          name="message"
          rows={3}
          maxLength={2000}
          aria-describedby="message-help"
          defaultValue={currentResponse?.message ?? ""}
          className={`mt-2 min-h-24 ${FIELD}`}
        />
      </div>

      {/*
        The button says whose answer it sends. The main member answering for a
        household of four and a cousin answering for themselves are pressing
        two different buttons, and "Send our answer" was the old model's words
        for both.
      */}
      <Button type="submit" disabled={sending} className="mt-7 w-full text-base">
        {sending
          ? "Sending…"
          : asked.length > 1
            ? currentResponse
              ? "Update these answers"
              : "Send these answers"
            : perMember
              ? currentResponse
                ? "Update my answer"
                : "Send my answer"
              : currentResponse
                ? "Update our answer"
                : "Send our answer"}
      </Button>
      {/*
        The button's own words change to "Sending…", which a screen-reader user
        focused on it will not hear: the accessible name changing under focus is
        not an announcement. This is.
      */}
      <span role="status" aria-live="polite" className="sr-only">
        {sending
          ? asked.length > 1
            ? "Sending your household's answers."
            : "Sending your answer."
          : ""}
      </span>
    </form>
  );
}
