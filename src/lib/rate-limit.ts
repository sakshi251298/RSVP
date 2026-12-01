/**
 * A fixed-window rate limiter.
 *
 * It guards the two endpoints that take no account and no session: submitting
 * a household's answer and changing it. Those are reachable by anyone holding
 * a link — and by anyone trying links — so they are where abuse lands.
 *
 * Two buckets, checked independently:
 *
 *   - **per token**, so one link cannot be hammered however many connections
 *     the caller has; and
 *   - **per IP**, so one connection cannot walk the token space however many
 *     different tokens it presents.
 *
 * One alone would not do. A per-token limit cannot see a guesser, because every
 * guess is a new token; a per-IP limit cannot see a botnet pounding one stolen
 * link.
 *
 * Where the counters live is a configuration choice, not a property of this
 * file: see `RATE_LIMIT_STORE` and `lib/rate-limit-store`. In memory — still
 * the default — means per-process, which holds on one server and is a speed
 * bump behind several. `RATE_LIMIT_STORE=redis` puts them somewhere every
 * instance can see, which is the only arrangement under which the per-IP
 * bucket means anything behind a load balancer.
 *
 * Neither is a substitute for the token being unguessable in the first place
 * (32 bytes of HMAC output), which is what actually makes guessing hopeless;
 * this makes it expensive as well.
 *
 * `warnIfRateLimiterIsNotShared` says at startup which arrangement is in force,
 * because "per-process" is a property nobody can see from the outside until it
 * matters. The other thing a deployment has to declare is how many proxies are
 * in front of it — TRUSTED_PROXY_HOPS, see `clientIp`.
 *
 * ## One entry point for real traffic
 *
 * A network store cannot be read synchronously, so everything that limits an
 * actual request goes through `rateLimitAsync` / `checkPublicWriteAsync`: both
 * public write routes, and sign-in (`auth/signin-limit`). The synchronous
 * `checkPublicWrite` is gone — it had no callers left — and synchronous
 * `rateLimit` survives only as the in-memory test seam described at its own
 * definition. Nothing that serves a request may use it.
 */

import {
  MemoryWindows,
  createMemoryRateLimitStore,
  createRedisRateLimitStore,
  type RateLimitStore,
} from "./rate-limit-store";

export interface RateLimitRule {
  /** Requests allowed inside one window. */
  limit: number;
  windowMs: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  /** Whole seconds until the current window ends; 0 when allowed. */
  retryAfterSeconds: number;
}

/**
 * The limits the public write endpoints run with.
 *
 * Ten answers a minute from one link is far above anything a household does —
 * a person correcting their party size twice is nowhere near it — and far
 * below a useful attack rate. Thirty a minute from one address covers a family
 * behind one NAT answering together.
 */
export const PUBLIC_WRITE_LIMITS = {
  perToken: { limit: 10, windowMs: 60_000 } satisfies RateLimitRule,
  perIp: { limit: 30, windowMs: 60_000 } satisfies RateLimitRule,
};

/** This process's in-memory counters, behind both the sync and default paths. */
const processWindows = new MemoryWindows();

/**
 * Count one request against `key` in **this process's memory**, and say whether
 * it may proceed.
 *
 * ## Read this before calling it
 *
 * **It ignores `RATE_LIMIT_STORE` entirely.** Configure Redis, and this function
 * still counts in a map local to this process — a synchronous function cannot
 * read a network store, so it cannot do anything else. Behind N instances the
 * effective limit is therefore N times the rule it is given, and the per-IP
 * bucket means very little under a load balancer. That is the exact hole
 * `rateLimitAsync` exists to close, and it is how sign-in throttling ended up
 * per-process for a while (KAN-36).
 *
 * **So: no code that serves a request may call this.** As of KAN-36 the only
 * callers are the unit tests of the in-memory window itself —
 * `tests/unit/rate-limit.test.ts` and `tests/unit/trusted-proxy.test.ts`, which
 * exercise window edges, key independence and the bound on the windows map, and
 * want the memory path on purpose. Every live caller (both public write routes,
 * sign-in) is on `rateLimitAsync` / `checkPublicWriteAsync`. It is kept rather
 * than deleted only so those tests can state what they are testing; if they ever
 * move to the async path, delete this and `windowCount` with them.
 *
 * `now` is a parameter so the window's edges are testable as arguments rather
 * than by waiting a minute. A refused request still does not extend the window:
 * a fixed window, not a penalty box.
 */
export function rateLimit(
  key: string,
  rule: RateLimitRule,
  now: number = Date.now(),
): RateLimitDecision {
  return processWindows.hit(key, rule, now);
}

/** Test seam: how many in-memory windows are held right now. */
export function windowCount(): number {
  return processWindows.size();
}

// ---------------------------------------------------------------------------
// The store
// ---------------------------------------------------------------------------

/** The values `RATE_LIMIT_STORE` accepts. */
export const RATE_LIMIT_STORES = ["memory", "redis"] as const;
export type RateLimitStoreName = (typeof RATE_LIMIT_STORES)[number];

/**
 * Which store the configuration asks for. Memory when unset, so a checkout
 * with no environment at all runs the suite and `next dev` without a Redis.
 */
export function configuredStoreName(): string {
  return process.env.RATE_LIMIT_STORE?.trim().toLowerCase() || "memory";
}

function isKnownStore(name: string): name is RateLimitStoreName {
  return (RATE_LIMIT_STORES as readonly string[]).includes(name);
}

/**
 * Whether the configured store is one every instance can see.
 *
 * An unrecognised value is neither shared nor usable: see `createStore`.
 */
export function isSharedStoreConfigured(): boolean {
  return configuredStoreName() === "redis";
}

async function createStore(): Promise<RateLimitStore> {
  const name = configuredStoreName();

  if (!isKnownStore(name)) {
    /**
     * A typo must not quietly become per-process counters. Falling back to
     * memory is the one behaviour that cannot be allowed here: the operator
     * believes they have a shared limit, nothing says otherwise, and the
     * effective limit is multiplied by the instance count — the exact failure
     * this store exists to remove. Throwing means every request through the
     * async path fails closed until the value is fixed, which is loud.
     */
    throw new Error(
      `RATE_LIMIT_STORE is "${name}"; expected one of ${RATE_LIMIT_STORES.join(", ")}. ` +
        "Refusing to fall back to per-process counters.",
    );
  }

  if (name === "memory") return createMemoryRateLimitStore(processWindows);

  // Dynamic so the Redis client — and the Node built-ins underneath it — are
  // never pulled into a bundle that does not use them. `instrumentation.ts`
  // imports this module and Next compiles that file for the Edge runtime,
  // where a static `node:net` import takes down every route in the app.
  const { createRedisCommands } = await import("./rate-limit-redis");
  return createRedisRateLimitStore(await createRedisCommands());
}

let storePromise: Promise<RateLimitStore> | null = null;
let injectedStore: RateLimitStore | null = null;

function activeStore(): Promise<RateLimitStore> {
  if (injectedStore) return Promise.resolve(injectedStore);
  if (storePromise) return storePromise;

  const pending = createStore();
  storePromise = pending;
  /**
   * A store that could not be built is not cached as a permanent failure. A
   * Redis that is down when the first request arrives comes back, and when it
   * does the next request should connect rather than inherit a rejected
   * promise for the life of the process. Requests in the meantime still fail
   * closed — the limiter turns the rejection into a refusal.
   */
  pending.catch(() => {
    if (storePromise === pending) storePromise = null;
  });
  return pending;
}

/**
 * Test seam: run on this store instead of the configured one. `null` restores
 * the configured store.
 */
export function setRateLimitStore(store: RateLimitStore | null): void {
  injectedStore = store;
  storePromise = null;
}

/**
 * Test seam: the counters are process-global, so each test starts clean.
 *
 * Returns a promise when the active store is one that has to be asked, and
 * `void` for the in-memory default — so the synchronous callers that existed
 * before a shared store did still work unchanged. Awaiting it is always safe.
 */
export function resetRateLimits(): void | Promise<void> {
  processWindows.clear();
  resetStoreFailureLog();

  const store = injectedStore;
  if (store) return store.reset();

  // Deliberately does not *create* a store: a suite running on the default
  // should not open a Redis connection in `beforeEach` to clear counters that
  // are sitting in the map just cleared above.
  if (!storePromise) return;
  return storePromise.then(
    (s) => s.reset(),
    // Nothing to clear in a store that was never reachable.
    () => {},
  );
}

// ---------------------------------------------------------------------------
// The limiter
// ---------------------------------------------------------------------------

/**
 * How long a caller is told to wait when the *limiter* is broken rather than
 * the caller being over their limit.
 *
 * Short on purpose. The honest traffic being turned away here has done nothing
 * wrong, so the answer should expire about as fast as a blip does, rather than
 * telling a household to come back in a minute because a cache restarted.
 */
export const STORE_FAILURE_RETRY_AFTER_SECONDS = 5;

/** How long to wait for the store before calling it unreachable. */
function storeTimeoutMs(): number {
  const raw = process.env.RATE_LIMIT_STORE_TIMEOUT_MS?.trim();
  if (!raw || !/^\d+$/.test(raw)) return 1_000;
  const parsed = Number.parseInt(raw, 10);
  return parsed > 0 ? parsed : 1_000;
}

export interface LimiterOptions {
  /** Overrides `RATE_LIMIT_STORE_TIMEOUT_MS`. */
  timeoutMs?: number;
  /** Called on each failure, before the request is refused. */
  onStoreFailure?: (error: unknown) => void;
}

export interface Limiter {
  hit(
    key: string,
    rule: RateLimitRule,
    now?: number,
  ): Promise<RateLimitDecision>;
  checkPublicWrite(
    request: Request,
    token: string,
    now?: number,
  ): Promise<PublicWriteCheck>;
}

/**
 * A store that hangs is an outage too.
 *
 * A refused connection rejects promptly; a dropped network, a saturated Redis
 * or a half-open socket does not reject at all. Without a deadline the limiter
 * would hold the request open until something upstream gave up, which turns a
 * cache problem into an app-wide stall — and a request that never completes is
 * not "fail closed", it is just broken.
 */
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`rate limit store did not answer within ${ms}ms`)),
      ms,
    );
    // Never a reason to hold the process open.
    (timer as { unref?: () => void }).unref?.();
  });

  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/**
 * The decision when the limiter cannot count.
 *
 * **Fail closed.** If the store cannot be reached the request is refused, not
 * waved through. These endpoints are writes reachable with a link alone, and
 * the limiter is the only thing standing between a guesser and an unbounded
 * number of attempts; an outage of the limiter must not become an outage of the
 * protection. The alternative — allow on error — means an attacker who can make
 * the store unreachable, or who simply waits for it to be, gets no limit at
 * all, and a window of unlimited attempts is precisely the thing worth having.
 *
 * It costs availability: while the store is down, honest households cannot
 * answer. That is the trade accepted here, which is why the wait returned is
 * seconds rather than a window, and why the failure is logged as an error
 * rather than swallowed.
 */
const failedClosed: RateLimitDecision = {
  allowed: false,
  retryAfterSeconds: STORE_FAILURE_RETRY_AFTER_SECONDS,
};

/**
 * Build a limiter over a store.
 *
 * Exported because "two instances share one limit" is only demonstrable if two
 * limiters can exist at once. Production uses exactly one, lazily, below.
 */
export function createLimiter(
  store: RateLimitStore | (() => Promise<RateLimitStore>),
  options: LimiterOptions = {},
): Limiter {
  const resolve = typeof store === "function" ? store : async () => store;

  const hit: Limiter["hit"] = async (key, rule, now = Date.now()) => {
    try {
      /**
       * The deadline covers *resolving* the store as well as asking it, and
       * that is not belt and braces. A client connecting to an address nothing
       * is listening on does not necessarily reject — node-redis reconnects on
       * a schedule, and `connect()` can stay pending for as long as it keeps
       * trying. With the deadline around only the query, the first request
       * after a Redis went away hung indefinitely instead of being refused,
       * which is the failure this whole file is supposed to rule out. Found by
       * pointing the real client at a closed port.
       */
      return await withDeadline(
        (async () => (await resolve()).hit(key, rule, now))(),
        options.timeoutMs ?? storeTimeoutMs(),
      );
    } catch (error) {
      (options.onStoreFailure ?? reportStoreFailure)(error);
      return failedClosed;
    }
  };

  return {
    hit,

    /**
     * The address is checked first, and a request refused on the address does
     * not count against the token: otherwise one flooding IP could lock a
     * household out of its own answer — denial of service by proxy.
     */
    async checkPublicWrite(request, token, now = Date.now()) {
      const byIp = await hit(
        `ip:${clientIp(request)}`,
        PUBLIC_WRITE_LIMITS.perIp,
        now,
      );
      if (!byIp.allowed) {
        return { ok: false, retryAfterSeconds: byIp.retryAfterSeconds };
      }

      const byToken = await hit(
        `token:${token}`,
        PUBLIC_WRITE_LIMITS.perToken,
        now,
      );
      if (!byToken.allowed) {
        return { ok: false, retryAfterSeconds: byToken.retryAfterSeconds };
      }

      return { ok: true };
    },
  };
}

/**
 * Say so when the limiter is failing closed, but not once per refused request:
 * a store outage under load would otherwise produce the log volume of the
 * traffic itself, at the moment the logs are being read.
 */
let lastStoreFailureLog = 0;
function reportStoreFailure(error: unknown): void {
  const now = Date.now();
  if (lastStoreFailureLog && now - lastStoreFailureLog < 60_000) return;
  lastStoreFailureLog = now;

  console.error(
    "[rate-limit] The rate limit store is unreachable; public write requests " +
      "are being refused (failing closed) until it recovers.",
    error instanceof Error ? error.message : error,
  );
}

/** Test seam: let the next failure log rather than be throttled. */
export function resetStoreFailureLog(): void {
  lastStoreFailureLog = 0;
}

const defaultLimiter = createLimiter(activeStore);

/**
 * Count one request against `key` in the configured store.
 *
 * Fails closed: a store that cannot be reached produces a refusal, never an
 * allowance.
 */
export function rateLimitAsync(
  key: string,
  rule: RateLimitRule,
  now: number = Date.now(),
): Promise<RateLimitDecision> {
  return defaultLimiter.hit(key, rule, now);
}

/** The check both public write endpoints make, against the configured store. */
export function checkPublicWriteAsync(
  request: Request,
  token: string,
  now: number = Date.now(),
): Promise<PublicWriteCheck> {
  return defaultLimiter.checkPublicWrite(request, token, now);
}

// ---------------------------------------------------------------------------
// Startup
// ---------------------------------------------------------------------------

/**
 * Say out loud, at startup, where the counters live.
 *
 * The thing worth saying is that in-memory counters are per-process: behind N
 * instances the effective limit is N times what this file says, and a
 * round-robin load balancer is enough to make the per-IP bucket substantially
 * useless. What is wrong with leaving that undocumented is that nothing about a
 * deployment reveals it — the limiter looks like it is working, every instance
 * refuses the 31st request it personally saw, and the only symptom is abuse
 * that never quite gets throttled.
 *
 * `RATE_LIMIT_STORE=redis` is a real shared store and silences the warning
 * because the problem is gone. `RATE_LIMIT_STORE=memory` also silences it, and
 * that one is an acknowledgement rather than a fix: an operator writing down
 * that they know — one instance, or an edge limiter doing the real work in
 * front. It exists so the warning can be acknowledged instead of learned to be
 * ignored, which is how a startup warning stops being read.
 *
 * An unrecognised value gets its own warning, in every environment rather than
 * only production. Not a style preference: the async path refuses every request
 * until it is fixed, and the operator should hear why at boot rather than from
 * a 429 graph.
 */
export function warnIfRateLimiterIsNotShared(): void {
  const name = configuredStoreName();

  if (!isKnownStore(name)) {
    console.warn(
      `[rate-limit] RATE_LIMIT_STORE is "${name}", which is not one of ` +
        `${RATE_LIMIT_STORES.join(", ")}. Public write requests will be refused ` +
        "until this is corrected: the limiter fails closed rather than falling " +
        "back to per-process counters.",
    );
    return;
  }

  if (name === "redis") return;
  if (process.env.NODE_ENV !== "production") return;
  if (process.env.RATE_LIMIT_STORE) return;

  console.warn(
    "[rate-limit] Rate limiting is in-memory and therefore per-process. " +
      "Behind more than one instance the effective limit is multiplied by the " +
      "instance count, and the per-IP bucket stops being meaningful under a " +
      "load balancer. Set RATE_LIMIT_STORE=redis for a shared store, run one " +
      "instance, or enforce these limits at the edge. Set " +
      "RATE_LIMIT_STORE=memory to acknowledge this and silence the warning.",
  );
}

// ---------------------------------------------------------------------------
// The caller's address
// ---------------------------------------------------------------------------

/** The bucket every caller whose address cannot be established shares. */
const SHARED_BUCKET = "unknown";

/**
 * How many proxies are in front of this process, per TRUSTED_PROXY_HOPS.
 *
 * Read on each call rather than cached: the cost is one small parse on a path
 * that already does a database lookup and an HMAC, and it keeps the setting
 * honest under a test harness or a reload that changes the environment after
 * modules have loaded.
 *
 * Anything that is not a non-negative integer — a typo, a stray unit, an empty
 * value — reads as 0. An unreadable setting must mean *no* trust, never some:
 * the failure mode of guessing is that the limiter silently stops working,
 * which is the bug this replaced.
 */
function trustedProxyHops(): number {
  const raw = process.env.TRUSTED_PROXY_HOPS?.trim();
  if (!raw) return 0;
  if (!/^\d+$/.test(raw)) return 0;
  return Number.parseInt(raw, 10);
}

/**
 * The caller's address as far as this process can *justify*.
 *
 * `x-forwarded-for` is a header: it is written by whoever is calling, and is
 * worth something only when a proxy you control appended the entry you read.
 * Taking the first entry unconditionally — which is what this did — handed the
 * caller the key to their own bucket. A client sending a fresh
 * `x-forwarded-for` per request got a fresh bucket per request, so the per-IP
 * limit never tripped. That is not a small loss: the per-token bucket cannot
 * see a guesser at all, because every guess is a new token, so the IP bucket
 * was the entire defence against walking the token space.
 *
 * So trust is declared, not inferred:
 *
 *   - **0 hops (the default)** — in front of no proxy the header is pure client
 *     input. It is ignored completely, and every caller shares one bucket. That
 *     is deliberately blunt: a single shared bucket throttles honest traffic
 *     together, which is the safe direction to be wrong in, and the per-token
 *     bucket still does its own work. `x-real-ip` is ignored for the same
 *     reason — it is just as forgeable.
 *   - **N hops** — the Nth entry from the right. With client → p1 → app and one
 *     trusted hop, p1 appended the client's address and it is rightmost. Add a
 *     proxy in front and the client's address moves one to the left, which is
 *     exactly what N counts. Entries to the left of it are whatever the client
 *     chose to send and are never read.
 *
 * A header with fewer entries than the declared hops is not what the
 * configuration says it is, so it falls back to the shared bucket rather than
 * picking whichever entry happens to be there: a misconfiguration should
 * over-throttle, not stop limiting.
 */
export function clientIp(request: Request): string {
  const hops = trustedProxyHops();
  if (hops === 0) return SHARED_BUCKET;

  const forwarded = request.headers.get("x-forwarded-for");
  if (!forwarded) return SHARED_BUCKET;

  const entries = forwarded
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length < hops) return SHARED_BUCKET;

  return entries[entries.length - hops] || SHARED_BUCKET;
}

export type PublicWriteCheck =
  | { ok: true }
  | { ok: false; retryAfterSeconds: number };

/*
 * The synchronous `checkPublicWrite` was removed in KAN-36. Both public write
 * routes had already moved to `checkPublicWriteAsync` in KAN-33 and nothing else
 * called it, so all it could do was offer a future caller a limiter that quietly
 * ignores `RATE_LIMIT_STORE`.
 */

/**
 * The refusal. It says only that there were too many requests and when to try
 * again — never which bucket ran out, nor anything about the link presented.
 * Telling a guesser which of their inputs was interesting is free information.
 */
export function rateLimited(retryAfterSeconds: number): Response {
  return Response.json(
    {
      error: {
        code: "RATE_LIMITED",
        message: "Too many requests. Please wait a moment and try again.",
        retryAfterSeconds,
      },
    },
    { status: 429, headers: { "retry-after": String(retryAfterSeconds) } },
  );
}
