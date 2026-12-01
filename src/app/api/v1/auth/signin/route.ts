import { error } from "@/lib/http";
import { sessionCookieHeader } from "@/auth/session-cookie";
import {
  readCredentials,
  redirectTo,
  redirectToFormError,
  type Wants,
} from "@/auth/credentials-request";
import { checkSignIn } from "@/auth/signin-limit";
import { signIn } from "@/services/auth";

export const dynamic = "force-dynamic";

/**
 * Sign in.
 *
 * **One refusal, used everywhere.** Every way of failing that is not the rate
 * limit — unparseable body, missing email, blank password, unknown account,
 * wrong password, an account with no password at all — returns the value of
 * `refused()`. There is exactly one `401` expression in this file, which is
 * what makes the account-discovery oracle closed by construction rather than
 * by everyone remembering to keep two messages in step.
 *
 * The service helps: `signIn` returns `{ ok: false }` with no reason attached,
 * so there is nothing here to accidentally branch on. See `services/auth`.
 *
 * There is also no validation step. A nine-character password is not a 422
 * here — it is a failed attempt, like every other wrong password — because a
 * 422 for a too-short password and a 401 for a wrong one would tell a caller
 * the minimum length, and more usefully would be a second code path for a
 * failure, which is where these things come apart.
 */

/**
 * The one refusal.
 *
 * The message is written to be true for every case and to pick no side. It
 * names neither the email nor the password as the thing that was wrong, and it
 * does not suggest signing up, which would be a hint that the address is free.
 */
const REFUSAL = "Those sign-in details are not correct.";

function refused(wants: Wants, next: string): Response {
  return wants === "redirect"
    ? redirectToFormError("/signin", "invalid", next)
    : error(401, "SIGN_IN_FAILED", REFUSAL);
}

/**
 * The rate-limit refusal, which *is* allowed to be its own answer.
 *
 * It says nothing about the account — not whether it exists, not which bucket
 * filled — only that there have been too many attempts and when to try again.
 * It is reported separately from the 401 because a person who has genuinely
 * mistyped their password five times needs to be told why the form has stopped
 * responding, and because 429 with `Retry-After` is what a client should see.
 */
function tooMany(
  wants: Wants,
  next: string,
  retryAfterSeconds: number,
): Response {
  if (wants === "redirect") {
    return redirectToFormError("/signin", "rate_limited", next);
  }
  return new Response(
    JSON.stringify({
      error: {
        code: "RATE_LIMITED",
        message: "Too many sign-in attempts. Please wait and try again.",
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
  if (!read.ok) return refused(read.wants, "/");

  const { wants, credentials } = read;

  // Before the lookup and before the hash: an attempt that is not going to be
  // answered should not cost a database round trip or Argon2id's memory.
  const allowed = await checkSignIn(request, credentials.email);
  if (!allowed.ok) {
    return tooMany(wants, credentials.next, allowed.retryAfterSeconds);
  }

  const result = await signIn({
    email: credentials.email,
    password: credentials.password,
  });

  if (!result.ok) return refused(wants, credentials.next);

  const cookie = sessionCookieHeader(result.token);

  if (wants === "redirect") return redirectTo(credentials.next, cookie);

  // 204: the cookie is the whole answer. A body repeating the person's own id
  // and email would be the first place a future change puts something that
  // should not be in a response to a credential post.
  return new Response(null, { status: 204, headers: { "set-cookie": cookie } });
}
