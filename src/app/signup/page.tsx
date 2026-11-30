import type { Metadata, Viewport } from "next";
import { CredentialsForm, oneOf } from "@/app/signin/credentials-form";

/**
 * Create an account. Unstyled for the same reason the sign-in page is — the
 * design system ticket re-skins every page at once.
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
    <main>
      <h1>Create an account</h1>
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
      <p>
        Already have one? <a href="/signin">Sign in</a>.
      </p>
    </main>
  );
}
