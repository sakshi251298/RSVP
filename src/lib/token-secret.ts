/**
 * The secret every capability link is derived from, and nothing else.
 *
 * It is a module of its own, apart from `lib/tokens`, for one reason:
 * `instrumentation.ts` reads it at startup to fail a misconfigured deploy
 * loudly, and Next compiles instrumentation for every runtime it supports,
 * the Edge one included. `lib/tokens` reaches `node:crypto`, which the Edge
 * bundler refuses outright — and because instrumentation runs before anything
 * else, that refusal takes down every route in `next dev` with a 500,
 * including ones that touch no token. Nothing here imports crypto, so it is
 * safe in any runtime.
 */

/**
 * The kinds of capability link this app issues. Part of the HMAC message, so a
 * token minted for one kind can never be replayed as another even if two rows
 * somehow shared an id.
 */
export type TokenKind =
  | "invitation"
  | "rsvp"
  | "event-general"
  | "email-verification"
  | "password-reset";

/**
 * Fixed, well-known, and therefore worthless as a secret — which is the point.
 * Dev and test need determinism across process restarts; production must not be
 * allowed to run on a value that is printed in this file.
 */
const DEV_TOKEN_SECRET = "dev-insecure-token-secret";

let cachedSecret: string | undefined;

/**
 * Read lazily, never at import time: the test harness and Next both set the
 * environment after modules load, and a module-level read would freeze whatever
 * happened to be there first.
 */
export function tokenSecret(): string {
  if (cachedSecret !== undefined) return cachedSecret;

  const fromEnv = process.env.TOKEN_SECRET;
  if (fromEnv && fromEnv.length > 0) {
    cachedSecret = fromEnv;
    return cachedSecret;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "TOKEN_SECRET is not set. Every invitation, RSVP and general event link " +
        "is derived from it: without it the server can neither issue nor verify " +
        "a link, and setting one later invalidates every link already issued.",
    );
  }

  cachedSecret = DEV_TOKEN_SECRET;
  return cachedSecret;
}

/** Test-only escape hatch: forget a secret read earlier in this process. */
export function resetTokenSecret(): void {
  cachedSecret = undefined;
}
