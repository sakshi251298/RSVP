import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { oneOf } from "@/app/signin/credentials-form";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { MIN_PASSWORD_LENGTH } from "@/services/auth";
import { inspectResetLink } from "@/services/password-reset";

/**
 * The page at the end of a reset link: choose a new password, or find out why
 * you cannot.
 *
 * ## Looking at it does not spend it
 *
 * The GET calls `inspectResetLink`, which reads and does not write. That is the
 * difference between this page and `/verify/[token]`, and it is forced by what
 * the two links do: following a verification link *is* the whole action, so
 * doing it on GET is right. Following a reset link is only the first half — the
 * person still has to choose a password — so a GET that consumed the token
 * would mean a mail client's link prefetch destroyed every reset link before
 * its owner clicked it, and a person who pressed back lost theirs.
 *
 * So: GET decides what to draw, POST decides what happens. The POST re-checks
 * everything under a conditional write, so this read is never the thing being
 * trusted — see the note on `inspectResetLink`.
 *
 * ## Four outcomes, four different things said
 *
 * "Choose a password", "that link expired", "that link has been used" and "that
 * link opens nothing" are genuinely different situations with different next
 * steps, and somebody holding a link that does not work needs to know which one
 * they are in. There is no oracle to protect here: every one of these facts is
 * about a token the reader is already holding, and none of them names an
 * account or says whether any address is registered. That is the same line
 * `/verify/[token]` draws, in the same place.
 *
 * It prints neither an address nor the token. The token is in the URL already;
 * putting it in the body as well would only add places for it to be read out of.
 *
 * Plain forms, no client component, design-system tokens only.
 */

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  title: "Choose a new password",
  // A reset URL in a search index or a referrer header is a link somebody else
  // can follow into the account.
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

function Outcome({
  heading,
  children,
  action,
}: {
  heading: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-12">
      <div className="w-full max-w-md">
        <h1 className="text-2xl font-bold">{heading}</h1>
        <Card className="mt-6 gap-4 p-6">
          <p className="text-sm text-muted-foreground">{children}</p>
          {action}
        </Card>
      </div>
    </main>
  );
}

const AGAIN = (
  <Button asChild className="w-fit">
    <a href="/reset-password">Ask for a new link</a>
  </Button>
);

const FIELD_LABEL = "block text-sm font-medium text-foreground";

export default async function ResetPasswordPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { token } = await params;
  const search = await searchParams;
  const link = await inspectResetLink(token);

  if (!link.ok) {
    if (link.reason === "USED") {
      return (
        <Outcome
          heading="That link has been used"
          action={
            <Button asChild className="w-fit">
              <a href="/signin">Sign in</a>
            </Button>
          }
        >
          A password has already been set with this link, so it will not work
          again. If that was you, sign in with the new password. If it was not,
          ask for another link straight away — and note that setting a password
          signs out every device, so nobody else is still signed in.
        </Outcome>
      );
    }

    if (link.reason === "EXPIRED") {
      return (
        <Outcome heading="That link has expired" action={AGAIN}>
          Reset links last one hour, which is deliberately short — a link that
          works for a day is a link that still works when it leaks. This one is
          past that, so ask for a fresh one.
        </Outcome>
      );
    }

    // UNKNOWN: never issued, mistyped, cut short by a mail client, or replaced
    // by a newer link. They are indistinguishable from the token alone, and the
    // one useful thing to say is the same for all of them.
    return (
      <Outcome heading="That link opens nothing" action={AGAIN}>
        It may have been copied incompletely — links sometimes break across two
        lines in an email — or a newer link may have replaced it. Only the most
        recent link for an account works.
      </Outcome>
    );
  }

  const error = oneOf(search, "error");

  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-12">
      <div className="w-full max-w-md">
        <h1 className="text-2xl font-bold">Choose a new password</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Setting it signs you out everywhere, including here, so you will sign
          in again with the new one.
        </p>

        <Card className="mt-6 gap-0 p-6">
          {error ? (
            <div className="mb-4 rounded-md border border-destructive bg-destructive/10 px-4 py-3 text-sm text-foreground">
              <p role="alert">
                {error === "weak"
                  ? `That password is too short. Use at least ${MIN_PASSWORD_LENGTH} characters.`
                  : "That did not work. Please type the password again."}
              </p>
            </div>
          ) : null}

          <form
            className="grid gap-4"
            method="post"
            action={`/api/v1/auth/password-reset/${encodeURIComponent(token)}`}
          >
            <div className="grid gap-1.5">
              <label className={FIELD_LABEL} htmlFor="password">
                New password
              </label>
              {/*
                `new-password`, so a password manager offers to generate one
                rather than filling in the password that has just gone wrong.
                The field's value is never rendered back into the markup.
              */}
              <Input
                id="password"
                name="password"
                type="password"
                autoComplete="new-password"
                required
                minLength={MIN_PASSWORD_LENGTH}
                maxLength={1024}
                aria-describedby="password-requirement"
              />
              <p
                className="text-xs text-muted-foreground"
                id="password-requirement"
              >
                At least {MIN_PASSWORD_LENGTH} characters. Length is the only
                rule — a long phrase beats a short password with a symbol in it.
              </p>
            </div>

            <Button type="submit" size="lg">
              Set my new password
            </Button>
          </form>
        </Card>
      </div>
    </main>
  );
}
