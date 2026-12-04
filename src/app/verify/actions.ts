"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { currentUserFromCookieStore } from "@/auth/session-cookie";
import { checkVerificationResend } from "@/auth/verification-limit";
import { resendVerification } from "@/services/email-verification";

/**
 * Asking for the link again, from the page rather than the API.
 *
 * A server action for the reasons `host/families/actions.ts` sets out: the
 * API's write endpoints take a bearer token and deliberately refuse the
 * session cookie, and a server-rendered page cannot present a bearer token
 * without putting a live credential into the markup. The action reads the
 * `HttpOnly` cookie on the server, and no credential reaches the page.
 *
 * A plain `<form action={...}>` with no `onSubmit`, so it submits with the
 * bundle still in flight or never arriving. Somebody who has just signed up
 * and cannot find the mail must not also need JavaScript to ask again.
 *
 * The outcome travels back as a query parameter and never as a message built
 * here: the page owns the words, and the parameter is one of three fixed
 * values. The address is not among them — it is not in the URL, so it is not
 * in browser history or in a referrer.
 */

const VERIFY = "/verify";

export async function resendVerificationAction(): Promise<void> {
  const user = await currentUserFromCookieStore();
  // Signed out, so there is no account to send to and nothing to say about
  // whichever one the person meant. Sign-in first, then back here.
  if (!user) redirect(`/signin?next=${encodeURIComponent(VERIFY)}`);

  // The limiter reads `x-forwarded-for` off a `Request`; an action has the same
  // headers, just not wrapped in one. The hop-counting rules are unchanged —
  // see `clientIp` — so a deployment behind no proxy still shares one bucket.
  const request = new Request("http://localhost/verify", {
    headers: new Headers(await headers()),
  });

  const allowed = await checkVerificationResend(request, user.id);
  if (!allowed.ok) redirect(`${VERIFY}?sent=rate_limited`);

  const result = await resendVerification(user.id);
  if (!result.ok) redirect(`${VERIFY}?sent=already`);

  redirect(`${VERIFY}?sent=1`);
}
