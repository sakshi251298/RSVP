import type { ReactNode } from "react";

import { Card } from "@/components/ui/card";

/**
 * The frame both credential pages sit in: one centred card on the page
 * background, the heading above the form, one link below it.
 *
 * Shared rather than written twice because sign-in and signup are the same page
 * with different words, and a visible difference between them would read as a
 * difference in what they do. It lives beside `credentials-form.tsx` for the
 * same reason that does.
 *
 * `min-h-dvh` rather than `min-h-screen`: on a phone, `100vh` is the viewport
 * with the browser's address bar hidden, so a card centred in it sits slightly
 * low and the page scrolls by exactly the height of that bar.
 *
 * A server component with no interactivity, which is the point — these pages
 * must render without JavaScript.
 */
export function AuthShell({
  heading,
  subheading,
  footer,
  children,
}: {
  heading: string;
  subheading: string;
  footer: ReactNode;
  children: ReactNode;
}) {
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-12">
      <div className="w-full max-w-md">
        <h1 className="text-2xl font-bold">{heading}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{subheading}</p>

        <Card className="mt-6 gap-0 p-6">{children}</Card>

        <p className="mt-6 text-center text-sm text-muted-foreground">
          {footer}
        </p>
      </div>
    </main>
  );
}
