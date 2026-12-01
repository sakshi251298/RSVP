import type { Metadata, Viewport } from "next";
import { CredentialsForm, oneOf } from "@/app/signin/credentials-form";
import { AuthShell } from "@/app/signin/auth-shell";

/**
 * Create an account. The same frame and the same form as sign-in, deliberately
 * — they are one page with different words, and a visible difference between
 * them would read as a difference in what they do. It works without JavaScript
 * for the same reasons; see `credentials-form.tsx`.
 */

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  title: "Create an account",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function SignUpPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const search = await searchParams;

  return (
    <AuthShell
      heading="Create an account"
      subheading="To invite households and see who is coming."
      footer={
        <>
          Already have one? <a className="underline" href="/signin">Sign in</a>.
        </>
      }
    >
      <CredentialsForm
        action="/api/v1/auth/signup"
        submitLabel="Create account"
        next={oneOf(search, "next")}
        error={oneOf(search, "error")}
        // `new-password` so a password manager offers to generate one rather
        // than filling in the person's existing password for this site.
        autoComplete="new-password"
        requireMinLength
      />
    </AuthShell>
  );
}
