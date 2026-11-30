import { tokenSecret } from "@/lib/token-secret";
import { warnIfRateLimiterIsNotShared } from "@/lib/rate-limit";

/**
 * Next runs this once when the server starts, before it serves a request.
 *
 * `tokenSecret()` throws in production when TOKEN_SECRET is missing. Calling it
 * here turns that into a startup failure rather than a 500 on the first host who
 * tries to copy a link — a misconfigured deploy should fail loudly and
 * immediately, not look healthy until somebody invites a household.
 *
 * The import is from `lib/token-secret`, not `lib/tokens`, and that matters.
 * Next compiles this file for every runtime it supports, the Edge one included,
 * and `lib/tokens` reaches `node:crypto` — which the Edge bundler refuses
 * outright. Because instrumentation runs before anything else, that refusal
 * took down *every* route in `next dev` with a 500, including ones that touch
 * no token at all. Found by opening the first page of the app in a browser; the
 * test suite never saw it, because tests import these modules directly and
 * never build an Edge bundle.
 */
export function register(): void {
  tokenSecret();
  // Not a failure — the app is correct on one instance — but a property of the
  // deployment that nothing else would reveal. `lib/rate-limit` touches no Node
  // built-in, so it is safe in the Edge bundle for the same reason
  // `lib/token-secret` is.
  warnIfRateLimiterIsNotShared();
}
