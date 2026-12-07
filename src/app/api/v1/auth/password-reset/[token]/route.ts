import { error } from "@/lib/http";
import {
  readCredentials,
  redirectTo,
  type Wants,
} from "@/auth/credentials-request";
import { MIN_PASSWORD_LENGTH } from "@/services/auth";
import { completePasswordReset } from "@/services/password-reset";

export const dynamic = "force-dynamic";

/**
 * Set a new password, using a link from the inbox.
 *
 * ### No session comes out of this
 *
 * The success answer carries no `set-cookie`, and that is the deliberate
 * consequence of the thing this endpoint exists to do: completing a reset
 * revokes every session for the account, this request's included. Minting a
 * fresh one on the way out would undo that for whoever is holding the link —
 * which is fine when that is the account's owner and is exactly wrong when it
 * is somebody who has got into their mail. So the browser is sent to sign in
 * with the password it just chose, and the API caller gets a 204 and does the
 * same.
 *
 * ### The outcomes, and why they may differ from each other
 *
 * Unlike the request endpoint above it, this one is allowed to say which thing
 * went wrong, and for the same reason the verification outcome page is: every
 * fact it reports is a fact about a token the caller is already holding. "This
 * link has already been used", "this link expired" and "this link opens
 * nothing" name no account and say nothing about whether any address is
 * registered. A single blank refusal for all three would send somebody back to
 * their inbox for a link they are already holding.
 *
 * `410 Gone` rather than 404 for the three dead-token cases: the link is a
 * capability that did exist or plainly never did, and "gone" is what a client
 * should act on by asking for a new one. The 422 for a short password is a
 * different kind of answer because it is a different situation — the link is
 * still alive and the person should simply type a longer password, which is why
 * the service does not spend the token on it.
 *
 * The password itself never appears in a response, a redirect URL or an error.
 */

/** Where a browser goes when the attempt did not take. Never with the password. */
function backToForm(token: string, code?: string): Response {
  const path = `/reset-password/${encodeURIComponent(token)}`;
  // With no code, the page works out for itself which of the dead-link
  // situations this is and explains it. There is one set of words for that and
  // it lives on the page.
  return redirectTo(code ? `${path}?error=${code}` : path);
}

function done(wants: Wants): Response {
  return wants === "redirect"
    ? redirectTo("/signin?reset=1")
    : new Response(null, { status: 204 });
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await params;
  const read = await readCredentials(request);

  if (!read.ok) {
    return read.wants === "redirect"
      ? backToForm(token, "invalid")
      : error(400, "INVALID_JSON", "Request body must be JSON.");
  }

  const { wants, credentials } = read;
  const result = await completePasswordReset(token, credentials.password);

  if (result.ok) return done(wants);

  if (result.reason === "WEAK_PASSWORD") {
    return wants === "redirect"
      ? backToForm(token, "weak")
      : error(
          422,
          "WEAK_PASSWORD",
          `A password needs at least ${MIN_PASSWORD_LENGTH} characters.`,
        );
  }

  if (wants === "redirect") return backToForm(token);

  // One status for the three dead-token cases, with the reason in the code so
  // a client can word it. They are the same kind of failure and want the same
  // action — ask for a new link.
  const message =
    result.reason === "USED"
      ? "That link has already been used to set a password."
      : result.reason === "EXPIRED"
        ? "That link has expired. Reset links last one hour."
        : "That link opens nothing. Ask for a new one.";

  return error(410, `RESET_LINK_${result.reason}`, message);
}
