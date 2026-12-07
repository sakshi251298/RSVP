import {
  readCredentials,
  redirectTo,
  type Wants,
} from "@/auth/credentials-request";
import { checkPasswordResetRequest } from "@/auth/reset-limit";
import { requestPasswordReset } from "@/services/password-reset";

export const dynamic = "force-dynamic";

/**
 * Ask for a password reset link.
 *
 * **One answer, for everything that is not the rate limit.** Unparseable body,
 * missing address, an address that is not an address, an address nobody has
 * registered, an address somebody has — all of them return the value of
 * `accepted()`. There is exactly one success expression in this file and no
 * other non-429 expression at all, which is what makes the account-discovery
 * oracle closed by construction rather than by everybody remembering to keep
 * two branches in step.
 *
 * The service helps the same way `signIn` does: `requestPasswordReset` returns
 * `void`, so there is nothing here to branch on even by accident. See
 * `services/password-reset` for the whole argument, including the one part of
 * the oracle — timing — that this design does not close and why.
 *
 * ### There is no validation step, deliberately
 *
 * No Zod schema, no "that is not an email address", no 422. Signup has one and
 * should; this endpoint must not. A 422 for a malformed address and a 204 for a
 * well-formed one is already a difference a prober can read, and more to the
 * point a validation branch is a *second* code path out of this handler — which
 * is precisely where the identical answer comes apart six months from now. An
 * address that cannot match anything simply matches nothing, which is what the
 * lookup already does with it.
 *
 * The address is still bounded, by the limiter and by the body size the
 * platform accepts, and it never reaches a query unnormalised — `normalizeEmail`
 * is inside the service.
 *
 * ### The rate limit is allowed to be its own answer
 *
 * It says only that there have been too many requests, names no bucket, and is
 * reached **before anything looks for an account** — so a 429 means "too much
 * traffic", never "that address is real". A limit applied only to addresses
 * that exist would reopen the oracle from behind.
 */

/**
 * The one answer.
 *
 * Phrased, in the page it redirects to, as a conditional: if that address has
 * an account, a link is on its way. The conditional is not coyness, it is the
 * literal truth and the only form of words that is true for both callers.
 */
function accepted(wants: Wants): Response {
  // 204 for API callers: there is nothing to say that is not in the person's
  // inbox, and a body would be the first place a future change puts something
  // that distinguishes the two cases.
  return wants === "redirect"
    ? redirectTo("/reset-password?sent=1")
    : new Response(null, { status: 204 });
}

function tooMany(wants: Wants, retryAfterSeconds: number): Response {
  if (wants === "redirect") {
    return redirectTo("/reset-password?sent=rate_limited");
  }
  return new Response(
    JSON.stringify({
      error: {
        code: "RATE_LIMITED",
        message: "Too many reset requests. Please wait and try again.",
        retryAfterSeconds,
      },
    }),
    {
      status: 429,
      headers: {
        "content-type": "application/json",
        "retry-after": String(retryAfterSeconds),
      },
    },
  );
}

export async function POST(request: Request): Promise<Response> {
  const read = await readCredentials(request);

  // An unreadable body is accepted rather than refused. It is the one case
  // where returning the ordinary answer feels wrong and is right: a 400 here
  // is a branch, and a branch is what a prober looks for. There is nothing to
  // do with a body we could not read except nothing.
  if (!read.ok) return accepted(read.wants);

  const { wants, credentials } = read;

  // Before the lookup, and keyed on what the caller sent rather than on what
  // was found: a refused request must cost no query and must be refused
  // identically for an address with no account.
  const allowed = await checkPasswordResetRequest(request, credentials.email);
  if (!allowed.ok) return tooMany(wants, allowed.retryAfterSeconds);

  await requestPasswordReset(credentials.email);

  return accepted(wants);
}
