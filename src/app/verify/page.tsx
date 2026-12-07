import type { Metadata, Viewport } from "next";
import { redirect } from "next/navigation";
import { currentUserFromCookieStore } from "@/auth/session-cookie";
import { isVerified } from "@/services/email-verification";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { resendVerificationAction } from "./actions";

/**
 * Where a person waits for the link, and asks for another.
 *
 * It is the one page the rest of the feature points at: the refusal a gated
 * host gets names `/verify`, and so does every outcome page for a link that
 * does not work. So it has to answer two questions — what is being waited for,
 * and how to get another — and nothing else.
 *
 * **It never shows the link.** The link travels by mail or it proves nothing;
 * a page that printed it would confirm the address of whoever is looking at the
 * screen, which is the one thing verification exists to rule out. The address
 * is not shown either: the person knows which account they signed into, and an
 * address on a page is an address in a screenshot.
 *
 * Signed in is required, and that is deliberate rather than convenient — see
 * the resend endpoint. Without it this page would take an address and tell a
 * stranger whether it has an account.
 */

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  title: "Confirm your email address",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function VerifyPendingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const search = await searchParams;
  const value = search.sent;
  const sent = Array.isArray(value) ? value[0] : value;

  const user = await currentUserFromCookieStore();
  if (!user) redirect(`/signin?next=${encodeURIComponent("/verify")}`);

  // Already done, so there is nothing to wait for and no form to show. Saying
  // it here rather than redirecting away keeps the person oriented: they
  // followed a link that said "ask for another" and deserve an answer.
  if (await isVerified(user.id)) {
    return (
      <main className="flex min-h-dvh items-center justify-center px-4 py-12">
        <div className="w-full max-w-md">
          <h1 className="text-2xl font-bold">Already confirmed</h1>
          <Card className="mt-6 gap-4 p-6">
            <p className="text-sm text-muted-foreground">
              Your email address is confirmed. You can create events and invite
              households.
            </p>
            <Button asChild className="w-fit">
              <a href="/host/families">Go to your households</a>
            </Button>
          </Card>
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-12">
      <div className="w-full max-w-md">
        <h1 className="text-2xl font-bold">Confirm your email address</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Before you can create an event or invite anybody, we need to know the
          address on your account reaches you.
        </p>

        {/*
          All three of these are the outcome of the one form on this page, and
          all three take focus on load.

          The form posts, the action redirects, and the answer is simply
          *present* in the markup of the next page rather than inserted into a
          live one — which is the case several screen readers say nothing at
          all about, `role="alert"` or not. Moving focus is what says it. On
          this page especially: somebody who cannot tell whether the button did
          anything presses it again, and the thing behind the button is a rate
          limiter that will then refuse them.

          `autofocus` on `tabindex="-1"` is HTML and not script, which this
          page needs — it is where a locked-out host is sent, and it works with
          scripting off.

          Whether it is actually *spoken* is unverified. See the manual
          checklist in `docs/a11y/wcag-2.2-aa.md`.
        */}
        {sent === "1" ? (
          <p
            role="status"
            tabIndex={-1}
            autoFocus
            className="mt-6 rounded-md border border-border bg-muted px-4 py-3 text-sm text-foreground"
          >
            A new link is on its way. It works once and stops working after 24
            hours; the previous link no longer works.
          </p>
        ) : null}
        {sent === "rate_limited" ? (
          <p
            role="alert"
            tabIndex={-1}
            autoFocus
            className="mt-6 rounded-md border border-destructive bg-destructive/10 px-4 py-3 text-sm text-foreground"
          >
            That is a lot of links in a short time. Please wait a while before
            asking for another, and check your spam folder meanwhile.
          </p>
        ) : null}
        {sent === "already" ? (
          <p
            role="status"
            tabIndex={-1}
            autoFocus
            className="mt-6 rounded-md border border-border bg-muted px-4 py-3 text-sm text-foreground"
          >
            Your address is already confirmed, so nothing was sent.
          </p>
        ) : null}

        <Card className="mt-6 gap-4 p-6">
          <p className="text-sm text-muted-foreground">
            We sent a link when you signed up. If it never arrived, or it has
            expired, we can send another.
          </p>
          <form action={resendVerificationAction}>
            <Button type="submit">Send the link again</Button>
          </form>
        </Card>

        <p className="mt-6 text-center text-sm text-muted-foreground">
          Wrong address?{" "}
          <a className="underline" href="/host/families">
            Your households
          </a>{" "}
          are still yours in the meantime.
        </p>
      </div>
    </main>
  );
}
