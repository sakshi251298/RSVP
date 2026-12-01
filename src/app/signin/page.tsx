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
      <CredentialsForm
        action="/api/v1/auth/signin"
        submitLabel="Sign in"
        next={oneOf(search, "next")}
        error={oneOf(search, "error")}
        autoComplete="current-password"
      />
    </AuthShell>
  );
}
