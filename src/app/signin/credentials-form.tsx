import { sameSitePath, DEFAULT_LANDING } from "@/auth/credentials-request";
import { MIN_PASSWORD_LENGTH } from "@/services/auth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * The form both the sign-in and signup pages use.
 *
 * One component rather than two near-identical ones, because the things that
 * matter about it are the things that would drift: that the password field is
 * `type="password"`, that neither field's value is ever rendered back into the
 * markup, and that `next` is sanitised before it reaches an attribute.
 *
 * **It works with JavaScript off and must keep doing so.** That rules a few
 * things out and they are not negotiable here:
 *
 *   - No `onSubmit`, no `fetch`, no server action. A plain
 *     `<form method="post">` to the same route handler the API exposes.
 *   - No client component anywhere in the tree — not even for a label. The
 *     design system's `Label` is Radix-based and carries `"use client"`, so
 *     these pages use a plain `<label>` with the same token classes. `Button`
 *     and `Input` are server-safe and are used as-is.
 *   - Nothing Radix. A Radix `Select` or `Checkbox` renders a hidden input it
 *     populates with script, which submits nothing when there is no script.
 *
 * Styling is design-system tokens only (see `src/app/globals.css`); there is no
 * colour literal here and nothing arbitrary.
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

const FIELD_LABEL = "block text-sm font-medium text-foreground";

export function CredentialsForm({
  action,
  submitLabel,
  next,
  error,
  autoComplete,
  requireMinLength = false,
  forgotPasswordHref,
}: {
  action: string;
  submitLabel: string;
  next: string | null;
  error: string | null;
  autoComplete: "current-password" | "new-password";
  requireMinLength?: boolean;
  /**
   * Where "Forgot your password?" goes, when the page wants one. Sign-in does;
   * signup has nothing to forget yet.
   *
   * A prop rather than a constant in here, because a link that appeared on both
   * forms would be a link offering to reset a password on the page where the
   * person is busy choosing one.
   */
  forgotPasswordHref?: string;
}) {
  // Sanitised here as well as in the route. The route is what actually decides
  // where the browser goes, but `next` arrives from the query string and is
  // about to become an attribute value, so it is not left to be someone else's
  // problem.
  const landing = next ? sameSitePath(next) : DEFAULT_LANDING;

  return (
    <>
      {error ? (
        /*
          The styling goes on the wrapper, not on the alert itself. `role="alert"`
          is what makes a screen reader announce this on arrival — the person has
          just been bounced back here and the reason is the only new thing on the
          page — and keeping the element bare keeps that attribute the whole of
          what the element says.
        */
        <div className="mb-4 rounded-md border border-destructive bg-destructive/10 px-4 py-3 text-sm text-foreground">
          <p role="alert">{MESSAGES[error] ?? FALLBACK}</p>
        </div>
      ) : null}

      <form className="grid gap-4" method="post" action={action}>
        {/*
          The destination travels in a hidden field rather than staying in this
          page's query string, so the POST carries it without the browser
          needing to put it anywhere new.
        */}
        <input type="hidden" name="next" value={landing} />

        <div className="grid gap-1.5">
          <label className={FIELD_LABEL} htmlFor="email">
            Email
          </label>
          {/*
            The submitted email is deliberately *not* echoed back into `value`
            after a failure. Re-filling the field would be a small kindness and
            would put the address into a page that is also reached by anyone who
            follows the browser's back button on a shared machine.
          */}
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            maxLength={320}
          />
        </div>

        <div className="grid gap-1.5">
          {/*
            The label and the way out, on one line. It sits beside the field it
            is about rather than under the button, which is where a person who
            has just failed to remember their password is looking.

            It is a standing affordance and not a statement about any address,
            so it is deliberately outside the `role="alert"` a bounced-back
            person hears first — "forgot your password?" read out as the reason
            a sign-in failed would be an answer the route refuses to give.
          */}
          <div className="flex items-baseline justify-between gap-4">
            <label className={FIELD_LABEL} htmlFor="password">
              Password
            </label>
            {forgotPasswordHref ? (
              <a className="text-sm underline text-muted-foreground" href={forgotPasswordHref}>
                Forgot your password?
              </a>
            ) : null}
          </div>
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete={autoComplete}
            required
            minLength={requireMinLength ? MIN_PASSWORD_LENGTH : undefined}
            maxLength={1024}
          />
          {requireMinLength ? (
            <p
              className="text-xs text-muted-foreground"
              id="password-requirement"
            >
              At least {MIN_PASSWORD_LENGTH} characters.
            </p>
          ) : null}
        </div>

        <Button type="submit" size="lg">
          {submitLabel}
        </Button>
      </form>
    </>
  );
}
