import type { Metadata, Viewport } from "next";
import { oneOf } from "@/app/signin/credentials-form";
import { AuthShell } from "@/app/signin/auth-shell";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * Where somebody who cannot sign in asks for a link.
 *
 * Built on the design system (`src/app/globals.css` is the only file allowed to
 * name a colour) and a plain `<form method="post">` posting to the same route
 * handler the API exposes — no JavaScript, no server action, no client
 * component anywhere in the tree. The reasons are the ones in
 * `signin/credentials-form.tsx` and one more that is specific to this page: the
 * person reaching it is already having a bad time, and a form that needs a
 * bundle to arrive before it submits is the wrong place to spend their patience.
 *
 * ## One confirmation, phrased as a conditional
 *
 * The route answers identically whether or not the address is registered, and
 * **this page is the other half of that promise.** A page that said "a link is
 * on its way" to one caller and "we have no account for that address" to the
 * other would reopen the account-discovery oracle in HTML, with the route's
 * careful identical headers intact and useless behind it.
 *
 * So there is one message, and it says: if that address has an account, a link
 * is on its way. That is not evasiveness for its own sake — it is the only
 * sentence that is true for both callers, and it still tells an honest person
 * exactly what to do next (go and look, and check the spam folder).
 *
 * The submitted address is deliberately **not** echoed back into the field.
 * Re-filling it would be a small kindness and would leave the address in a page
 * reachable with the back button on a shared machine.
 */

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  title: "Reset your password",
  // Nothing to index, and no referrer: this path is where a reset begins.
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

const FIELD_LABEL = "block text-sm font-medium text-foreground";

export default async function RequestResetPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const search = await searchParams;
  const sent = oneOf(search, "sent");

  return (
    <AuthShell
      heading="Reset your password"
      subheading="We will email you a link to choose a new one."
      footer={
        <>
          Remembered it? <a className="underline" href="/signin">Sign in</a>.
        </>
      }
    >
      {sent === "1" ? (
        /*
          `role="status"` rather than `role="alert"`: this is the expected
          outcome of what the person just did, not an interruption, and a
          screen reader should announce it politely once the page settles.
        */
        <div className="mb-4 rounded-md border border-border bg-muted px-4 py-3 text-sm text-foreground">
          <p role="status">
            If that address has an account, a link is on its way. It works once
            and stops working after one hour. Check your spam folder if it does
            not arrive.
          </p>
        </div>
      ) : null}

      {sent === "rate_limited" ? (
        <div className="mb-4 rounded-md border border-destructive bg-destructive/10 px-4 py-3 text-sm text-foreground">
          <p role="alert">
            That is too many reset requests in a short time. Please wait a while
            before trying again, and check your spam folder meanwhile — any link
            already sent still works.
          </p>
        </div>
      ) : null}

      <form className="grid gap-4" method="post" action="/api/v1/auth/password-reset">
        <div className="grid gap-1.5">
          <label className={FIELD_LABEL} htmlFor="email">
            Email
          </label>
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            maxLength={320}
            aria-describedby="reset-hint"
          />
          <p className="text-xs text-muted-foreground" id="reset-hint">
            The address on your account. The link lasts one hour and signs you
            out of your other devices when you use it.
          </p>
        </div>

        <Button type="submit" size="lg">
          Email me a link
        </Button>
      </form>
    </AuthShell>
  );
}
