import {
  clientIp,
  rateLimitAsync,
  type RateLimitRule,
} from "@/lib/rate-limit";
import { normalizeEmail } from "@/services/auth";

/**
 * How often a reset link may be asked for, and from where.
 *
 * Same limiter, same store, same shape as `signin-limit` and
 * `verification-limit`: `rateLimitAsync` counts in whichever store
 * `RATE_LIMIT_STORE` names, shared across instances when that is Redis, and
 * refuses rather than allows when the store cannot be reached. Only the policy
 * is here.
 *
 * **Both buckets await**, and this endpoint is the one where that matters most
 * of the three. A per-process counter behind N instances makes the real limit N
 * times what is written below, and this is simultaneously the endpoint that
 * spends somebody else's inbox (like a verification re-send) *and* the one that
 * takes an address a caller chose (like sign-in). It has both problems, so it
 * gets the shared store for both buckets.
 *
 * Two buckets, for the two things that can go wrong:
 *
 *   - **per address**, so one person's inbox cannot be filled with reset links
 *     by anybody who knows their email — which, since this form needs no
 *     credential at all, is anybody; and
 *   - **per IP**, so one host cannot work through a list of addresses and
 *     flood a great many inboxes at once, which no single per-address bucket
 *     can see.
 *
 * Either alone leaves the other untouched.
 *
 * ### The lockout trade, restated for this endpoint
 *
 * `signin-limit` documents it plainly and it applies here with one difference
 * that is worth being precise about. On sign-in, a full per-email bucket locks
 * the account's owner out of signing in. Here, a full per-address bucket stops
 * the owner **asking for a new link** — but it does not stop a link they have
 * already been sent from working, because nothing about the limit touches the
 * token. So the harm is smaller than sign-in's: somebody being harassed can
 * still use the mail already in their inbox, and the window rolls on its own.
 *
 * The alternatives are the same and are still worse. No per-address bucket
 * means anyone who knows an address can post an unlimited number of messages
 * from this domain into that inbox — a flood the recipient experiences as us
 * attacking them, and which costs this domain its sending reputation. Letting
 * requests through a full bucket "because they might be genuine" is not
 * available either: every request to this endpoint looks genuine, since there
 * is no credential to be wrong.
 *
 * ### What the limit must not become
 *
 * The buckets are keyed and checked **before anything looks for an account**,
 * so a refused request is refused identically whether or not the address is
 * registered. A limit that only counted requests for addresses that exist would
 * be an account-discovery oracle in its own right — the 429 would mean "that
 * one is real" — which is the precise bug the rest of this feature is built to
 * avoid. See the route.
 */
export const PASSWORD_RESET_LIMITS = {
  /**
   * Three an hour per address. Somebody who did not get the first mail tries
   * once or twice more and then goes looking in their spam folder; nobody
   * legitimately needs a fourth reset link for one address within the hour,
   * and three is the number past which the mail reads as harassment rather
   * than as a service.
   *
   * Lower than the verification re-send's five on purpose: that endpoint needs
   * a session, so its traffic can only come from the account's own holder.
   * This one needs nothing.
   */
  perAddress: { limit: 3, windowMs: 60 * 60_000 } satisfies RateLimitRule,
  /**
   * Ten an hour from one address, which clears a family or a small office
   * behind one NAT having a bad morning, while putting a hard ceiling on one
   * host working down a list of addresses.
   *
   * Lower than sign-in's fifty because the shapes differ: a reboot makes
   * everybody in an office sign in at once, and nothing makes everybody in an
   * office forget their password at once.
   */
  perIp: { limit: 10, windowMs: 60 * 60_000 } satisfies RateLimitRule,
};

export type ResetRequestCheck =
  | { ok: true }
  | { ok: false; retryAfterSeconds: number };

/**
 * Count this request and say whether to act on it.
 *
 * **The IP is checked first**, and a request refused on the IP does not count
 * against the address — the same ordering as sign-in and the verification
 * re-send, for the same reason: otherwise one flooding host could spend a
 * person's own allowance and leave them unable to ask for the link they
 * actually need.
 *
 * **The address is normalised before it is keyed**, so `Ada@` and `ada@` share
 * a bucket. Otherwise the per-address limit is bypassed by holding down the
 * shift key, and it is keyed the same way the lookup is.
 *
 * The refusal says only that there have been too many requests. It names
 * neither bucket and says nothing about any account, for the reasons
 * `signin-limit` gives and for one more that is specific to this endpoint: a
 * message distinguishing "too many for this address" from "too many from here"
 * would tell a prober which of the two they had hit, and the first of those is
 * a fact about an address.
 */
export async function checkPasswordResetRequest(
  request: Request,
  email: string,
  now: number = Date.now(),
): Promise<ResetRequestCheck> {
  const byIp = await rateLimitAsync(
    `password-reset-ip:${clientIp(request)}`,
    PASSWORD_RESET_LIMITS.perIp,
    now,
  );
  if (!byIp.allowed) {
    return { ok: false, retryAfterSeconds: byIp.retryAfterSeconds };
  }

  const byAddress = await rateLimitAsync(
    `password-reset-email:${normalizeEmail(email)}`,
    PASSWORD_RESET_LIMITS.perAddress,
    now,
  );
  if (!byAddress.allowed) {
    return { ok: false, retryAfterSeconds: byAddress.retryAfterSeconds };
  }

  return { ok: true };
}
