import {
  clientIp,
  rateLimit,
  type RateLimitRule,
} from "@/lib/rate-limit";
import { normalizeEmail } from "@/services/auth";

/**
 * How many sign-in attempts, from whom, before we stop answering.
 *
 * This uses the limiter that already exists — `rateLimit` from
 * `lib/rate-limit` — and adds no second mechanism. The only thing here is the
 * policy: which buckets a sign-in counts against, and how big they are. The
 * limiter's own file says what it is and is not (fixed window, in memory,
 * per-process, honest about being a speed bump behind a fleet); all of that
 * applies unchanged.
 *
 * Two buckets, for the two shapes of attack:
 *
 *   - **per email**, so one account cannot be worked through a password list
 *     however many addresses the attacker comes from; and
 *   - **per IP**, so one source cannot try one likely password against
 *     thousands of accounts — the spray, which the per-email bucket cannot see
 *     at all because each account gets only one attempt.
 *
 * Either alone leaves the other attack untouched.
 *
 * **The per-email bucket is an account lockout, and that is accepted.** It has
 * to be said plainly, because it is the one unpleasant property here: anyone
 * who knows a person's email address can spend that person's allowance on
 * wrong passwords and leave them unable to sign in until the window rolls.
 * Checking the address first (below) stops the *excess* of a flood deepening
 * it, but does not remove it, and nothing keyed on the email can.
 *
 * The alternatives were considered and are worse:
 *
 *   - **No per-email bucket.** Then a password list can be worked through
 *     against one named account from enough addresses, and the only thing in
 *     the way is Argon2id's cost. That is a real cost, but it is paid per
 *     guess by an attacker who can parallelise and is not paid by us at all
 *     once they have a stolen hash to work on offline.
 *   - **Let a correct password through a full bucket**, so only failures are
 *     throttled. This looks like it gets both and is in fact the worst option:
 *     "429 for a wrong password, 204 for the right one" is a free oracle, so
 *     an attacker simply reads the status code and guesses without limit. The
 *     limit would stop limiting the moment it started mattering.
 *
 * So the trade is: a temporary, self-healing lockout of fifteen minutes
 * against unbounded guessing at a named person's account. The window is
 * deliberately short for exactly this reason — it is sized to be survivable
 * when used against an innocent person, not to punish.
 */
export const SIGN_IN_LIMITS = {
  /**
   * Ten tries per email in fifteen minutes. A person who has forgotten which
   * of their two passwords it is does not reach ten; a password list does, in
   * the first second.
   */
  perEmail: { limit: 10, windowMs: 15 * 60_000 } satisfies RateLimitRule,
  /**
   * Fifty per address in the same window, which has to clear a shared office
   * or a family behind one NAT all signing in after a reboot, while still
   * putting a hard ceiling on a spray from one host.
   */
  perIp: { limit: 50, windowMs: 15 * 60_000 } satisfies RateLimitRule,
};

export type SignInCheck =
  | { ok: true }
  | { ok: false; retryAfterSeconds: number };

/**
 * Count this attempt and say whether to answer it.
 *
 * **Every attempt counts, successful ones included.** Counting only failures
 * would be kinder, and it is what most of these look like, but `rateLimit`
 * counts as it checks — there is no peek — and the alternative was either
 * editing that file or building a second counter beside it. Neither is worth
 * it: the limits above are set well clear of what a person does, so counting
 * successes costs nobody anything, and it removes a real weakness, which is
 * that an attacker holding one valid account could otherwise interleave
 * successful sign-ins to keep a shared bucket from ever filling.
 *
 * **The email is normalised before it is keyed**, so `Ada@` and `ada@` share a
 * bucket. Otherwise the per-email limit is bypassed by holding down the shift
 * key, which is not a high bar.
 *
 * **The address is checked first**, and an attempt refused on the address does
 * not count against the email. Otherwise one flooding host could lock a person
 * out of their own account — denial of service by proxy, which is a worse
 * outcome than the brute force this is preventing.
 *
 * The refusal says only that there were too many attempts. It does not say
 * which bucket ran out, because "you have tried this *email* too many times"
 * confirms the attacker is hitting something worth hitting, and it does not
 * say whether the account exists, which would reopen by the back door the
 * oracle the sign-in route closes at the front.
 */
export function checkSignIn(
  request: Request,
  email: string,
  now: number = Date.now(),
): SignInCheck {
  const byIp = rateLimit(`signin-ip:${clientIp(request)}`, SIGN_IN_LIMITS.perIp, now);
  if (!byIp.allowed) {
    return { ok: false, retryAfterSeconds: byIp.retryAfterSeconds };
  }

  const byEmail = rateLimit(
    `signin-email:${normalizeEmail(email)}`,
    SIGN_IN_LIMITS.perEmail,
    now,
  );
  if (!byEmail.allowed) {
    return { ok: false, retryAfterSeconds: byEmail.retryAfterSeconds };
  }

  return { ok: true };
}
