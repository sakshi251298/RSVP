import {
  clientIp,
  rateLimitAsync,
  type RateLimitRule,
} from "@/lib/rate-limit";
import { normalizeEmail } from "@/services/auth";

/**
 * How many sign-in attempts, from whom, before we stop answering.
 *
 * This uses the limiter that already exists — `rateLimitAsync` from
 * `lib/rate-limit` — and adds no second mechanism. The only thing here is the
 * policy: which buckets a sign-in counts against, and how big they are. The
 * limiter's own file says what it is (fixed window; counters in whichever store
 * `RATE_LIMIT_STORE` names, shared across instances when that is Redis; refusing
 * rather than allowing when the store cannot be reached); all of that applies
 * unchanged.
 *
 * **Both buckets go through the shared store.** They were first written against
 * the synchronous `rateLimit`, which counts in this process whatever the
 * configuration says — so behind N instances the effective sign-in limit was N
 * times what is written below, on the one endpoint where password guessing
 * happens. Moving only one bucket would recreate half of that: per-email alone
 * leaves a spray unlimited per instance, per-IP alone leaves a distributed
 * attack on one named account unlimited per instance. So both await.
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
 * would be kinder, and it is what most of these look like, but the limiter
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
 *
 * **It is async because the counters may be across a network**, and it fails
 * closed for the same reason the public write endpoints do: a store that cannot
 * be answered produces a refusal, never an allowance. The limiter turns the
 * outage into a refusal with a few seconds of retry-after, so a blip costs
 * honest people a retry rather than handing an attacker a window of unlimited
 * guessing — which, on this endpoint, is precisely the prize.
 *
 * The lockout property above is unchanged by that move, in both directions: the
 * window still rolls on its own with nobody intervening, and the address is
 * still checked first, so a flood cannot stack its whole volume onto a victim's
 * email bucket.
 */
export async function checkSignIn(
  request: Request,
  email: string,
  now: number = Date.now(),
): Promise<SignInCheck> {
  const byIp = await rateLimitAsync(
    `signin-ip:${clientIp(request)}`,
    SIGN_IN_LIMITS.perIp,
    now,
  );
  if (!byIp.allowed) {
    return { ok: false, retryAfterSeconds: byIp.retryAfterSeconds };
  }

  const byEmail = await rateLimitAsync(
    `signin-email:${normalizeEmail(email)}`,
    SIGN_IN_LIMITS.perEmail,
    now,
  );
  if (!byEmail.allowed) {
    return { ok: false, retryAfterSeconds: byEmail.retryAfterSeconds };
  }

  return { ok: true };
}
