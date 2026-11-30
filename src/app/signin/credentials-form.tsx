import { sameSitePath, DEFAULT_LANDING } from "@/auth/credentials-request";
import { MIN_PASSWORD_LENGTH } from "@/services/auth";

/**
 * The form both the sign-in and signup pages use.
 *
 * One component rather than two near-identical ones, because the things that
 * matter about it are the things that would drift: that the password field is
 * `type="password"`, that neither field's value is ever rendered back into the
 * markup, and that `next` is sanitised before it reaches an attribute.
 *
 * Unstyled on purpose — see the note on the sign-in page.
 */

/** A single search param, since Next hands them over as string | string[]. */
export function oneOf(
  search: Record<string, string | string[] | undefined>,
  key: string,
): string | null {
  const value = search[key];
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

/**
 * What each refusal code says to the person.
 *
 * The sign-in codes are **one message for every way of failing**, which is the
 * same rule the route follows: the page must not say "no account with that
 * email" where the API says "those details are not correct", or the oracle the
 * route closes is reopened by the page in front of it. Only signup's `taken`
 * is specific, and only because signup has to be — a person cannot be asked to
 * choose another address without being told this one is in use.
 */
const MESSAGES: Record<string, string> = {
  invalid: "Those sign-in details are not correct.",
  taken: "An account already exists for that email address.",
  rate_limited:
    "Too many attempts from here. Please wait a few minutes and try again.",
};

const FALLBACK = "That did not work. Please check the details and try again.";

export function CredentialsForm({
  action,
  submitLabel,
  next,
  error,
  autoComplete,
  requireMinLength = false,
}: {
  action: string;
  submitLabel: string;
  next: string | null;
  error: string | null;
  autoComplete: "current-password" | "new-password";
  requireMinLength?: boolean;
}) {
  // Sanitised here as well as in the route. The route is what actually decides
  // where the browser goes, but `next` arrives from the query string and is
  // about to become an attribute value, so it is not left to be someone else's
  // problem.
  const landing = next ? sameSitePath(next) : DEFAULT_LANDING;

  return (
    <>
      {error ? (
        // `role="alert"` so a screen reader announces it on arrival; the person
        // has just been bounced back here and the reason is the only new thing
        // on the page.
        <p role="alert">{MESSAGES[error] ?? FALLBACK}</p>
      ) : null}

      <form method="post" action={action}>
        {/*
          The destination travels in a hidden field rather than staying in this
          page's query string, so the POST carries it without the browser
          needing to put it anywhere new.
        */}
        <input type="hidden" name="next" value={landing} />

        <p>
          <label htmlFor="email">Email</label>
          <br />
          {/*
            The submitted email is deliberately *not* echoed back into `value`
            after a failure. Re-filling the field would be a small kindness and
            would put the address into a page that is also reached by anyone who
            follows the browser's back button on a shared machine.
          */}
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            maxLength={320}
          />
        </p>

        <p>
          <label htmlFor="password">Password</label>
          <br />
          <input
            id="password"
            name="password"
            type="password"
            autoComplete={autoComplete}
            required
            minLength={requireMinLength ? MIN_PASSWORD_LENGTH : undefined}
            maxLength={1024}
          />
          {requireMinLength ? (
            <>
              <br />
              <small>At least {MIN_PASSWORD_LENGTH} characters.</small>
            </>
          ) : null}
        </p>

        <button type="submit">{submitLabel}</button>
      </form>
    </>
  );
}
