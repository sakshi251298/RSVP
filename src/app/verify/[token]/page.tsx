import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { verifyEmail } from "@/services/email-verification";

/**
 * The page at the end of a verification link.
 *
 * **Four outcomes, four different things said.** That is the whole of the
 * acceptance criterion about a link that explains itself: "expired", "already
 * done", "this opens nothing" and "confirmed" are genuinely different
 * situations, and a person holding a link that does not work needs to know
 * which of them they are in to know what to do. There is no oracle to protect
 * here — every one of these facts is about a token the reader is already
 * holding, and none of them names an account.
 *
 * **It verifies on GET**, which is what a link in an email can do and nothing
 * else. The usual objection is that a mail client prefetching links would
 * consume the token, and that objection is answered by making a spent token
 * say "already confirmed" rather than fail: the person follows the link, the
 * page tells them the truth, and the account is verified either way. A form
 * with a button would be a second page for no gain, and it would not work in
 * the mail clients that strip forms.
 *
 * It prints neither the address nor the token. The address has no use on the
 * page, and a URL that has already been spent still should not be read out of
 * browser history or a referrer.
 */

export const dynamic = "force-dynamic";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
};

export const metadata: Metadata = {
  title: "Confirm your email address",
  // A verification URL in a search index or a referrer header is a link
  // somebody else can follow.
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

export default async function VerifyTokenPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const result = await verifyEmail(token);

  if (result.ok) {
    return (
      <Outcome
        heading="Email confirmed"
        action={
          <Button asChild className="w-fit">
            <a href="/host/families">Go to your households</a>
          </Button>
        }
      >
        That is everything. You can now create events and invite households.
      </Outcome>
    );
  }

  if (result.reason === "ALREADY_VERIFIED") {
    return (
      <Outcome
        heading="Already confirmed"
        action={
          <Button asChild className="w-fit">
            <a href="/host/families">Go to your households</a>
          </Button>
        }
      >
        This address was confirmed already, so there is nothing more to do. The
        link has been used and will not work again.
      </Outcome>
    );
  }

  if (result.reason === "EXPIRED") {
    return (
      <Outcome
        heading="That link has expired"
        action={
          <Button asChild className="w-fit">
            <a href="/verify">Send me a new link</a>
          </Button>
        }
      >
        Verification links last 24 hours. This one is past that, so it no longer
        confirms anything — sign in and ask for a fresh one.
      </Outcome>
    );
  }

  // UNKNOWN: never issued, mistyped, cut short by a mail client, or replaced by
  // a newer link. They are indistinguishable from the token alone, and the one
  // useful thing to say is the same for all of them.
  return (
    <Outcome
      heading="That link opens nothing"
      action={
        <Button asChild className="w-fit">
          <a href="/verify">Send me a new link</a>
        </Button>
      }
    >
      It may have been copied incompletely — links sometimes break across two
      lines in an email — or a newer link may have replaced it. Only the most
      recent link for an account works.
    </Outcome>
  );
}
