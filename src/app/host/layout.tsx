import type { ReactNode } from "react";
import { currentUserFromCookieStore } from "@/auth/session-cookie";
import { isVerified } from "@/services/email-verification";
import { HostNav } from "./nav";

/**
 * Everything behind a host's sign-in shares one bar; this is where it is hung.
 *
 * A layout rather than a component each page imports, for two reasons. The
 * first is that an import is a thing a new page can forget, and the pages
 * under `/host` are still arriving — a layout cannot be forgotten. The second
 * is the boundary: a layout applies to its subtree and to nothing else, so
 * `/host/**` gets the bar and `/invite/**` *cannot* get it, however the guest
 * page is later refactored. That is the acceptance criterion, enforced by the
 * router rather than by everyone remembering.
 *
 * ## Signed out renders nothing
 *
 * Not a sign-in prompt, not an empty bar — nothing. Every page under here
 * already redirects a visitor with no session to `/signin?next=…`, so the only
 * way to be signed out and still rendering this layout is for a millisecond
 * before that redirect takes effect. A bar flashing up in that gap, or worse
 * being cached, would be navigation for an account that does not exist.
 *
 * ## The cost, stated
 *
 * Two queries per host page render that were not there before: the session
 * lookup, and the verification check. The session lookup is the same one every
 * page beneath already makes — Next renders a layout and its page
 * concurrently, so it is not saved by the page having made it, but it is an
 * indexed lookup by token hash and the page's own data fetch dwarfs it.
 *
 * The verification check is the real addition, and it buys the banner. One
 * indexed read by primary key, against a hole where an unverified host learned
 * their state only by being refused mid-task. It could be folded into the
 * session lookup for free — `users` is already joined there and
 * `email_verified_at` is a column on it — but `src/auth/**` belongs to KAN-18
 * this wave, so that is a later one-line change in
 * `currentUserFromCookieStore` and a deletion here.
 */
export default async function HostLayout({
  children,
}: {
  children: ReactNode;
}) {
  const user = await currentUserFromCookieStore();
  const unverified = user ? !(await isVerified(user.id)) : false;

  return (
    <>
      {user ? <HostNav unverified={unverified} /> : null}
      {children}
    </>
  );
}
