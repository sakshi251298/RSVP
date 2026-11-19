import { tokenSecret } from "@/lib/tokens";

/**
 * Next runs this once when the server starts, before it serves a request.
 *
 * `tokenSecret()` throws in production when TOKEN_SECRET is missing. Calling it
 * here turns that into a startup failure rather than a 500 on the first host who
 * tries to copy a link — a misconfigured deploy should fail loudly and
 * immediately, not look healthy until somebody invites a household.
 */
export function register(): void {
  tokenSecret();
}
