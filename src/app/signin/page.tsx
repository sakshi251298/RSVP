import type { Metadata, Viewport } from "next";
import { CredentialsForm, oneOf } from "@/app/signin/credentials-form";

/**
 * Sign in.
 *
 * **Deliberately unstyled.** KAN-19 is building the design system and a later
 * ticket re-skins every page in the app at once; adding Tailwind or a component
 * library here would mean doing that work twice and conflicting with it.
 *
 * It is a plain `<form method="post">` posting to `/api/v1/auth/signin`, with
 * no JavaScript behind it. That is not only simplicity: it means the page works
 * with scripting off, the password is never held in client-side state, and the
 * one implementation of sign-in is the route handler the API already exposes
 * rather than a server action beside it.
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
    <main>
      <h1>Sign in</h1>
      <CredentialsForm
        action="/api/v1/auth/signin"
        submitLabel="Sign in"
        next={oneOf(search, "next")}
        error={oneOf(search, "error")}
        autoComplete="current-password"
      />
      <p>
        No account yet? <a href="/signup">Create one</a>.
      </p>
    </main>
  );
}
