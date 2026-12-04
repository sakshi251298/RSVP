import Link from "next/link";
import { Button } from "@/components/ui/button";

/**
 * The host's navigation bar.
 *
 * Until KAN-37 there was none, and `/host/families` in particular was
 * reachable only by typing it: the screens existed, worked, and were linked to
 * from nowhere. This is the fix, and it is deliberately the smallest thing
 * that fixes it rather than a redesign — two destinations and a way out.
 *
 * ## Why it is not a menu
 *
 * There are two links and a button. A hamburger with a disclosure widget would
 * need client JavaScript, a focus trap, an `aria-expanded` and an escape key,
 * all to hide three controls that fit across a 320px screen when allowed to
 * wrap. So the bar wraps instead: one row on a phone, one row on a desktop,
 * no breakpoint where anything is hidden and nothing to open. `forms work with
 * JavaScript disabled` is a project rule, and so this bar needs no script at
 * all — it is a server component with no interactive state.
 *
 * ## What it does not show
 *
 * **The host's email address.** `/verify` already argues the case and it
 * applies here with more force, because this bar is on every host page: an
 * address printed in the chrome is an address in every screenshot, every
 * screen share and every over-the-shoulder glance. The host knows which
 * account they signed into.
 *
 * There is also no "current page" marker. `aria-current` needs the pathname,
 * the pathname needs a client component, and a client component needs
 * JavaScript — for a bar of two links whose headings already say where you
 * are. Not worth it.
 *
 * ## Where it appears, and where it must not
 *
 * It is rendered by `src/app/host/layout.tsx` and therefore appears on
 * `/host/**` and nowhere else. That boundary is the point, not a convenience:
 * `/invite/**` is the guest's page, a guest has no account, and host chrome
 * there would at best be noise and at worst tell whoever a link was forwarded
 * to that there is a host console to go looking for. The layout is also what
 * keeps it off a signed-out visitor's screen — it renders nothing without a
 * user.
 */
export function HostNav({ unverified }: { unverified: boolean }) {
  return (
    <header className="border-b border-border bg-card text-card-foreground">
      <nav
        aria-label="Host"
        className="mx-auto flex w-full max-w-5xl flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3 sm:px-6"
      >
        <Link
          href="/"
          className="text-base font-semibold text-foreground underline-offset-4 hover:underline"
        >
          RSVP
        </Link>

        <ul className="flex list-none flex-wrap items-center gap-x-5 gap-y-2 p-0 text-sm">
          <li>
            <Link
              href="/host/events"
              className="text-foreground underline-offset-4 hover:underline"
            >
              Your events
            </Link>
          </li>
          <li>
            <Link
              href="/host/families"
              className="text-foreground underline-offset-4 hover:underline"
            >
              Your households
            </Link>
          </li>
        </ul>

        <div className="ml-auto">
          {/*
            A form, not a link, and the same reasoning the dashboard's own
            sign-out carries: signing out ends a session, so it must not be
            reachable by anything that merely follows or prefetches a URL —
            which is exactly what a crawler, a link prefetcher and a
            browser's own speculative loading all do to a `GET`.
          */}
          <form method="post" action="/api/v1/auth/signout">
            <input type="hidden" name="next" value="/signin" />
            <Button type="submit" variant="outline" size="sm">
              Sign out
            </Button>
          </form>
        </div>
      </nav>

      {unverified ? <UnverifiedBanner /> : null}
    </header>
  );
}

/**
 * The one thing KAN-16 left unfinished.
 *
 * Email verification gates publishing an event and sending invitations, and
 * nothing anywhere pointed an unverified host at `/verify`. They found out by
 * being refused, which is the worst possible moment: mid-task, having already
 * written the event. The bar is on every host page, so it is the one place
 * that can say so beforehand.
 *
 * `role="status"`, not `alert`: it is a standing condition the host arrives
 * into, not an event that just happened, and an assertive live region
 * interrupting every page load would be worse than the hole it closes. It is
 * also not dismissible — there is no preference store to remember a dismissal
 * in, and a banner that forgets itself on the next render is a worse lie than
 * one that stays until the thing it describes is fixed.
 */
function UnverifiedBanner() {
  return (
    <p
      role="status"
      className="border-t border-warning bg-warning/15 px-4 py-2 text-sm text-foreground sm:px-6"
    >
      <span className="mx-auto block w-full max-w-5xl">
        Your email address is not confirmed, so you cannot publish an event or
        send invitations yet.{" "}
        <Link href="/verify" className="font-medium underline">
          Confirm your email
        </Link>
        .
      </span>
    </p>
  );
}
