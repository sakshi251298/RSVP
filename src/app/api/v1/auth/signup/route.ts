import { z } from "zod";
import { error } from "@/lib/http";
import { sessionCookieHeader } from "@/auth/session-cookie";
import {
  readCredentials,
  redirectTo,
  redirectToFormError,
} from "@/auth/credentials-request";
import {
  signUp,
  MIN_PASSWORD_LENGTH,
  MAX_PASSWORD_LENGTH,
} from "@/services/auth";

export const dynamic = "force-dynamic";

/**
 * Create an account.
 *
 * The person is signed in on the way out — a signup that made you then go and
 * sign in has no reason to exist — and the session they get is the ordinary
 * one: same table, same cookie, same expiry.
 */

/**
 * `.email()` rather than a hand-rolled pattern, and `.max()` because the email
 * is about to be stored and compared.
 *
 * The password has a minimum length and no composition rules; see
 * MIN_PASSWORD_LENGTH for why. The maximum is there because Argon2id's cost is
 * paid by this server and the body is whatever the caller sent.
 */
const schema = z.object({
  email: z.string().trim().min(3).max(320).email(),
  password: z.string().min(MIN_PASSWORD_LENGTH).max(MAX_PASSWORD_LENGTH),
  displayName: z.string().trim().min(1).max(200).optional(),
});

export async function POST(request: Request): Promise<Response> {
  const read = await readCredentials(request);
  if (!read.ok) {
    return read.wants === "redirect"
      ? redirectToFormError("/signup", "invalid", "/")
      : error(400, "INVALID_JSON", "Request body must be JSON.");
  }

  const { wants, credentials } = read;
  const parsed = schema.safeParse(credentials);

  if (!parsed.success) {
    if (wants === "redirect") {
      return redirectToFormError("/signup", "invalid", credentials.next);
    }
    // The complaint says which *fields* are wrong and nothing about their
    // values. `parsed.error.flatten()` is safe to send because Zod's messages
    // for these rules name the constraint, not the input — but the password is
    // in the object that was parsed, so this is worth keeping an eye on: a
    // future `.refine()` with the value in its message would leak it here.
    return error(
      422,
      "VALIDATION_FAILED",
      `An account needs an email address and a password of at least ${MIN_PASSWORD_LENGTH} characters.`,
      parsed.error.flatten(),
    );
  }

  const result = await signUp({
    email: parsed.data.email,
    password: parsed.data.password,
    displayName: parsed.data.displayName ?? null,
  });

  if (!result.ok) {
    if (wants === "redirect") {
      return redirectToFormError("/signup", "taken", credentials.next);
    }
    // Signup *is* allowed to say the email is taken, unlike sign-in. It has to
    // be: the person cannot be told to pick another address without being told
    // this one is in use, and refusing to say so would not hide anything —
    // whether an address can register is observable from whether registering
    // works. Sign-in is the path where the same fact must stay hidden, because
    // there the caller needs no cooperation from the account's owner.
    return error(
      409,
      "EMAIL_TAKEN",
      "An account already exists for that email address.",
    );
  }

  const cookie = sessionCookieHeader(result.token);

  if (wants === "redirect") return redirectTo(credentials.next, cookie);

  return new Response(
    JSON.stringify({ id: result.user.id, email: result.user.email }),
    {
      status: 201,
      headers: { "content-type": "application/json", "set-cookie": cookie },
    },
  );
}
