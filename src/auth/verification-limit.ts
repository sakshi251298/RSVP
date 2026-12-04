import {
  clientIp,
  rateLimitAsync,
  type RateLimitRule,
} from "@/lib/rate-limit";

/**
 * How often an account may ask for its verification link again.
 *
 * Same shape as `signin-limit`, same limiter, same store: `rateLimitAsync`
 * counts in whichever store `RATE_LIMIT_STORE` names, shared across instances
 * when that is Redis, and refuses rather than allows when the store cannot be
 * reached. Only the policy is here.
 *
 * **Both buckets await, for the reason the sign-in ones do.** A re-send sends
 * mail; behind N instances a synchronous per-process counter would make the
 * real limit N times what is written below, on the one endpoint whose cost is
 * paid by somebody else's inbox and by this domain's sending reputation.
 *
 * What this limit is *not* for is worth stating, because it changes what the
 * buckets should be. This endpoint takes a session and no email address: the
 * only address it will ever send to is the one on the account already holding
 * the credential. So there is no account-discovery oracle to close, no reason
 * to key anything on an address a caller sent, and — unlike sign-in — no
 * lockout to trade against, because a full bucket costs the account only a
 * wait for a link it has already been sent.
 *
 * Two buckets, for the two things that can go wrong:
 *
 *   - **per account**, so one person's inbox cannot be filled by a held-down
 *     button, their own or anybody's who has their session; and
 *   - **per IP**, so one host cannot work through many accounts it holds
 *     sessions for and send a flood that no single per-account bucket sees.
 */
export const RESEND_LIMITS = {
  /**
   * Five an hour. A person who did not receive the first one tries two or
   * three times and then goes looking in their spam folder; nobody legitimately
   * needs a sixth link within the hour, and five messages is not a flood in
   * anybody's inbox.
   */
  perAccount: { limit: 5, windowMs: 60 * 60_000 } satisfies RateLimitRule,
  /**
   * Twenty an hour from one address, which clears an office or a family behind
   * one NAT signing several people up in an afternoon, while putting a ceiling
   * on a single host driving many accounts at once.
   */
  perIp: { limit: 20, windowMs: 60 * 60_000 } satisfies RateLimitRule,
};

export type ResendCheck =
  | { ok: true }
  | { ok: false; retryAfterSeconds: number };

/**
 * Count this request and say whether to send.
 *
 * **The address is checked first**, and a request refused on the address does
 * not count against the account — the same ordering as sign-in, and for the
 * same reason: otherwise one flooding host could spend a person's own
 * allowance and leave them unable to ask for the link they are waiting for.
 *
 * The account is keyed by **user id**, not by email. The id is what the session
 * resolved to, so it cannot be varied by the caller, and it does not need
 * normalising the way an address does.
 *
 * The refusal says only that there have been too many requests. It names
 * neither bucket, for the same reason sign-in's does not.
 */
export async function checkVerificationResend(
  request: Request,
  userId: string,
  now: number = Date.now(),
): Promise<ResendCheck> {
  const byIp = await rateLimitAsync(
    `verify-resend-ip:${clientIp(request)}`,
    RESEND_LIMITS.perIp,
    now,
  );
  if (!byIp.allowed) {
    return { ok: false, retryAfterSeconds: byIp.retryAfterSeconds };
  }

  const byAccount = await rateLimitAsync(
    `verify-resend-user:${userId}`,
    RESEND_LIMITS.perAccount,
    now,
  );
  if (!byAccount.allowed) {
    return { ok: false, retryAfterSeconds: byAccount.retryAfterSeconds };
  }

  return { ok: true };
}
