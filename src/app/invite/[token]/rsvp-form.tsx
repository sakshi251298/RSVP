"use client";

import { useState } from "react";
import type { FormEvent } from "react";

/**
 * The response form.
 *
 * Everything it checks, it checks for responsiveness only — so a guest learns
 * about a mistake while they are still looking at the field, rather than after
 * a round trip. The server validates the same submission again from scratch and
 * is the only enforcement point; a request that never touched this form has to
 * pass exactly the same rules.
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
  const [householdName, setHouseholdName] = useState("");
  const [message, setMessage] = useState(currentResponse?.message ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  /**
   * Returned only to a guest who arrived on the event's general link: nobody
   * listed them, so this is the only way back to the answer they just gave.
   * Coming back on the general link instead would start a second household.
   */
  const [returnLink, setReturnLink] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  const showParty = status !== "NO";

  function changeSize(raw: string) {
    setPartySize(raw);
    const parsed = Number.parseInt(raw, 10);
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 50) {
      setNames((current) => resize(current, parsed, householdMembers));
    }
  }

  async function submit(formEvent: FormEvent<HTMLFormElement>) {
    formEvent.preventDefault();
    setError(null);
    setSaved(false);

    if (status === "") {
      setError("Let the host know whether you're coming.");
      return;
    }

    const size = Number.parseInt(partySize, 10);
    const body = {
      status,
      partySize: status === "NO" ? 0 : Number.isFinite(size) ? size : null,
      attendeeNames:
        status === "NO" ? [] : names.map((n) => n.trim()).filter(Boolean),
      message: message.trim() || null,
      ...(askHouseholdName ? { householdName: householdName.trim() || null } : {}),
    };

    setSending(true);
    try {
      const response = await fetch(
        `/api/v1/public/invitations/${encodeURIComponent(token)}/rsvp`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        },
      );
      const payload = await response.json().catch(() => null);

      if (!response.ok) {
        setError(
          payload?.error?.message ??
            "We couldn't save your answer. Please try again.",
        );
        return;
      }
      setSaved(true);
      if (typeof payload?.responseToken === "string") {
        setReturnLink(`/invite/${encodeURIComponent(payload.responseToken)}`);
      }
    } catch {
      setError("We couldn't reach the server. Please try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <form className="card" onSubmit={submit} noValidate>
      <h2>Your response</h2>

      {error ? (
        <p className="error" role="alert">
          {error}
        </p>
      ) : null}
      {saved ? (
        <p className="saved" role="status">
          Thank you — your household&apos;s answer is saved.{" "}
          {returnLink ? (
            <>
              Keep this link to change it before the deadline:{" "}
              <a href={returnLink}>your response</a>. It is the only way back to
              this answer — opening the event link again would start a second
              household.
            </>
          ) : (
            <>
              You can come back to this link and change it any time before the
              deadline.
            </>
          )}
        </p>
      ) : null}

      <fieldset>
        <legend>Are you coming?</legend>
        <div className="choices">
          {CHOICES.map((choice) => (
            <label
              key={choice.value}
              className={`choice${status === choice.value ? " selected" : ""}`}
            >
              <input
                type="radio"
                name="status"
                value={choice.value}
                checked={status === choice.value}
                onChange={() => setStatus(choice.value)}
              />
              {choice.label}
            </label>
          ))}
        </div>
      </fieldset>

      {askHouseholdName ? (
        <fieldset>
          <label htmlFor="householdName">
            Your household
            <span className="hint">
              How should the host see you on the guest list?
            </span>
          </label>
          <input
            id="householdName"
            name="householdName"
            type="text"
            value={householdName}
            onChange={(e) => setHouseholdName(e.target.value)}
            placeholder="The Okonkwo family"
          />
        </fieldset>
      ) : null}

      {showParty ? (
        <>
          <fieldset>
            <label htmlFor="partySize">
              How many people are coming, including yourself?
              <span className="hint">
                Count every person from your household who will attend,
                including yourself. A household of four enters 4.
                {maxPartySize === null
                  ? null
                  : ` This event allows up to ${maxPartySize} per household.`}
              </span>
            </label>
            <input
              id="partySize"
              name="partySize"
              type="number"
              inputMode="numeric"
              min={status === "MAYBE" ? 0 : 1}
              max={maxPartySize ?? undefined}
              value={partySize}
              onChange={(e) => changeSize(e.target.value)}
            />
          </fieldset>

          <fieldset>
            <legend>Who is coming?</legend>
            <span className="hint">
              One name per person. Leave them all blank if you would rather not
              say.
            </span>
            <div className="names">
              {names.map((name, index) => (
                // The rows are positional — row 2 is "the second person" — so
                // the index is the identity here, not a stand-in for one.
                // eslint-disable-next-line react/no-array-index-key
                <input
                  key={index}
                  type="text"
                  name="attendeeName"
                  aria-label={`Name of person ${index + 1}`}
                  value={name}
                  onChange={(e) =>
                    setNames((current) =>
                      current.map((n, i) => (i === index ? e.target.value : n)),
                    )
                  }
                />
              ))}
            </div>
          </fieldset>
        </>
      ) : null}

      <fieldset>
        <label htmlFor="message">
          A message for the host
          <span className="hint">Optional — allergies, timing, anything.</span>
        </label>
        <textarea
          id="message"
          name="message"
          value={message}
          maxLength={2000}
          onChange={(e) => setMessage(e.target.value)}
        />
      </fieldset>

      <button type="submit" disabled={sending}>
        {sending ? "Saving…" : currentResponse ? "Update our answer" : "Send our answer"}
      </button>
    </form>
  );
}
