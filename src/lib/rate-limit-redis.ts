/**
 * The Redis implementation of the limiter's store transport.
 *
 * Reached only through a dynamic `import()` from `lib/rate-limit`, and that is
 * not tidiness. `instrumentation.ts` imports the limiter, Next compiles that
 * file for every runtime it supports including the Edge one, and the Edge
 * bundler refuses `node:net` outright — which is what the Redis client reaches
 * for. A static import here would take down every route in the app, including
 * ones that touch no token at all. A dynamic one is never evaluated unless
 * `RATE_LIMIT_STORE=redis`, so the bundle that does not use Redis never
 * contains it.
 */

import type { RedisClientType } from "redis";
import type { RedisCommands } from "./rate-limit-store";

/**
 * One request against one fixed window, as a single atomic step.
 *
 * It has to be one step. The obvious shape — read the count, decide, write the
 * count back — is a race: N concurrent requests all read the same value, all
 * conclude they are under the limit, and all proceed. A shared-store limiter
 * that does that allows roughly N times its limit under precisely the
 * concurrency it exists to handle, which is worse than useless because it
 * looks correct in a serial test.
 *
 * `INCR` is atomic and creates the key at 1, so "is this the first request in
 * the window" and "count it" are the same operation. The expiry is set only on
 * that first request, which is what makes the window fixed: a refused request
 * increments the counter but never pushes the window out, so a caller cannot
 * hold themselves — or the honest traffic behind the same NAT — locked out
 * indefinitely by continuing to retry.
 *
 * The `ttl < 0` branch is for the one case that would otherwise be permanent:
 * a key that exists without an expiry (a crash between INCR and PEXPIRE in an
 * older non-atomic version, or someone setting the key by hand) would count
 * forever and never reopen. Re-dating it heals that on the next request.
 *
 * Note what is absent: the calling process's clock. Redis's own expiry is the
 * only clock involved, so two instances with skewed clocks still agree on when
 * the window ends.
 */
const INCREMENT_WINDOW = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
end
local ttl = redis.call('PTTL', KEYS[1])
if ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return { count, ttl }
`;

/** Where the shared store is. Required when `RATE_LIMIT_STORE=redis`. */
function redisUrl(): string {
  const url = (
    process.env.RATE_LIMIT_REDIS_URL ??
    process.env.REDIS_URL ??
    ""
  ).trim();

  if (!url) {
    /**
     * Throwing rather than defaulting to `localhost`. A default would connect
     * to nothing in production and the limiter would spend its life failing
     * closed, which is safe but mystifying; and in development it would connect
     * to whatever happens to be listening on 6379. Asking for a shared store
     * without saying where it is has no sensible reading.
     */
    throw new Error(
      "RATE_LIMIT_STORE=redis requires RATE_LIMIT_REDIS_URL (or REDIS_URL).",
    );
  }

  return url;
}

/**
 * Wrap a connected client in the transport the store expects.
 *
 * Separate from connecting so the contract can be exercised against a real
 * server by a test that brings its own client.
 */
export function redisCommands(client: RedisClientType): RedisCommands {
  return {
    async incrementWindow(key, windowMs) {
      const reply = (await client.eval(INCREMENT_WINDOW, {
        keys: [key],
        arguments: [String(windowMs)],
      })) as [number, number];

      const [count, ttlMs] = reply;
      return { count: Number(count), ttlMs: Number(ttlMs) };
    },

    async deleteByPrefix(prefix) {
      // SCAN rather than KEYS: KEYS blocks the server for the length of the
      // keyspace, and this runs against a Redis that is not only ours.
      for await (const entry of client.scanIterator({
        MATCH: `${prefix}*`,
        COUNT: 500,
      })) {
        const keys = Array.isArray(entry) ? entry : [entry];
        if (keys.length > 0) await client.del(keys);
      }
    },
  };
}

let connected: Promise<RedisCommands> | null = null;

/**
 * Connect to the configured Redis, once per process.
 *
 * Two settings here are load-bearing for failing closed:
 *
 *   - `disableOfflineQueue` — by default the client *queues* commands while
 *     disconnected and resolves them if it reconnects. For a rate limiter that
 *     is the wrong shape entirely: a request would wait on a queue instead of
 *     getting an answer, and the limiter's own deadline would fire while the
 *     command sat there. Rejecting immediately is what turns a disconnection
 *     into a refusal.
 *   - `connectTimeout` — short, because the caller is an HTTP request that is
 *     already holding a connection open, and a slow refusal is close enough to
 *     an outage to be treated as one.
 *
 * The `error` listener is not optional. A node-redis client with no `error`
 * handler emits an unhandled `error` event, and an unhandled `error` event on
 * an EventEmitter takes the process down — so a Redis blip would crash the app
 * rather than degrade it. Logging is throttled by the limiter, not here; this
 * handler exists to make the event handled.
 */
export async function createRedisCommands(): Promise<RedisCommands> {
  if (connected) return connected;

  const pending = (async () => {
    /**
     * `webpackIgnore` because a dynamic import is not enough on its own.
     * Webpack follows dynamic imports when it decides what a bundle contains,
     * so `redis` was pulled into the Edge compilation of `instrumentation.ts`
     * — which imports the limiter for its startup warning — and the build
     * failed on `node:diagnostics_channel`, a scheme the Edge bundler will not
     * handle. This leaves the import for Node's own resolver at runtime, which
     * is the only runtime that ever reaches it; `serverExternalPackages` in
     * `next.config.ts` keeps the package out of the server bundle to match.
     */
    const { createClient } = await import(/* webpackIgnore: true */ "redis");

    const client = createClient({
      url: redisUrl(),
      disableOfflineQueue: true,
      socket: {
        connectTimeout: 1_000,
        /**
         * Give up rather than retry forever, and give up quickly.
         *
         * The default strategy reconnects indefinitely, which means
         * `connect()` against an address nothing is listening on never
         * settles at all. A limiter waiting on a promise that will not
         * resolve is not failing closed, it is hanging — so a few fast
         * attempts, then an Error, which makes `connect()` reject. The
         * rejection is what lets `createRedisCommands` drop its cached
         * attempt and try again on a later request, so a Redis that comes
         * back needs no restart of the app.
         */
        reconnectStrategy: (attempts) =>
          attempts >= 3
            ? new Error("redis unreachable; giving up this connection attempt")
            : Math.min(50 * 2 ** attempts, 500),
      },
    }) as RedisClientType;

    client.on("error", () => {
      // Deliberately empty. See above: the point is that the event is handled.
    });

    await client.connect();
    return redisCommands(client);
  })();

  connected = pending;
  // A failed connection is not cached as permanent: the next request should try
  // again rather than inherit a rejection for the life of the process.
  pending.catch(() => {
    if (connected === pending) connected = null;
  });

  return pending;
}
