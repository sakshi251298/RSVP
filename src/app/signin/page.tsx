import type { Metadata, Viewport } from "next";
import { CredentialsForm, oneOf } from "@/app/signin/credentials-form";
import { AuthShell } from "@/app/signin/auth-shell";

/**
 * Sign in.
 *
 * Built on the design system (see `src/app/globals.css`), and still a plain
 * `<form method="post">` posting to `/api/v1/auth/signin` with no JavaScript
 * behind it. That is not only simplicity: it means the page works with
 * scripting off, the password is never held in client-side state, and the one
 * implementation of sign-in is the route handler the API already exposes rather
 * than a server action beside it. See the note in `credentials-form.tsx` for
 * what that rules out of the styling.
 */

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  title: "Sign in",
  // A sign-in page has nothing to index, and `next` can name a host page.
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function SignInPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const search = await searchParams;

  return (
    <AuthShell
      heading="Sign in"
      subheading="To see who is coming to your events."
      footer={
        <>
          No account yet? <a className="underline" href="/signup">Create one</a>.
        </>
      }
    >
      {/*
        A reset signs the person out of every device, this one included (see
        `completePasswordReset`). That is surprising if nobody says so and
        alarming if it is merely discovered, so it is said here, where the
        reset route lands them.

        `role="status"`, not `alert`: it is the expected outcome of what they
        just did, not an interruption. It names no address, because the reset
        route puts none in the URL.
      */}
      {oneOf(search, "reset") === "1" ? (
        <div className="mb-4 rounded-md border border-border bg-muted px-4 py-3 text-sm text-foreground">
          <p role="status">
            Your password is changed, and you have been signed out on every
            device. Sign in with the new password.
          </p>
        </div>
      ) : null}

      <CredentialsForm
        action="/api/v1/auth/signin"
        submitLabel="Sign in"
        next={oneOf(search, "next")}
        error={oneOf(search, "error")}
        autoComplete="current-password"
        forgotPasswordHref="/reset-password"
      />
    </AuthShell>
  );
}
