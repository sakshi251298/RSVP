/**
 * Where the limiter's counters live.
 *
 * `lib/rate-limit` owns the policy — which buckets exist, what the limits are,
 * what a refusal looks like. This file owns only the counting, so that counting
 * somewhere every instance can see it is a swap of one object rather than a
 * change to any route.
 *
 * The interface is deliberately one method wide. Everything a fixed-window
 * limiter needs from a store is "increment this key, give it an expiry if it is
 * new, and tell me the count and what is left of the window" — and that has to
 * be *one* atomic step. Two round trips (read, then write) is a race that lets
 * N concurrent requests all read the same count and all decide they are the
 * first, which is how shared-store limiters quietly allow N times their limit
 * under exactly the load they exist for.
 */

import type { RateLimitDecision, RateLimitRule } from "./rate-limit";

export interface RateLimitStore {
  /**
   * Whether these counters are visible to every instance of the app.
   *
   * Read by the startup warning, not by the limiter: a per-process store is a
   * legitimate choice for one instance or for a deployment limiting at the
   * edge, and the app's job is to say which it is rather than to refuse.
   */
  readonly shared: boolean;

  /** For logs and the startup warning. */
  readonly name: string;

  /**
   * Count one request against `key` and decide.
   *
   * `now` is the calling process's clock and is used only by the in-memory
   * store, which has nothing else. A shared store answers from its own clock,
   * which is the point: two instances with skewed clocks must still agree on
   * when a window ends, and the only clock they share is the store's.
   *
   * Rejects when the store cannot be reached. It does not translate that into
   * a decision — the caller does, and it fails closed.
   */
  hit(
    key: string,
    rule: RateLimitRule,
    now: number,
  ): Promise<RateLimitDecision>;

  /** Drop every counter this store holds. The test suite's clean slate. */
  reset(): Promise<void>;
}

/**
 * The transport the Redis-backed store talks through.
 *
 * Narrow on purpose, and semantic rather than a general `eval`: the contract is
 * "atomic counter with an expiry, shared by every holder". That is the whole of
 * what the limiter needs, it is what the Lua script in `rate-limit-redis`
 * implements, and it is small enough that a test double is obviously equivalent
 * instead of being a second implementation of the limiter.
 */
export interface RedisCommands {
  /**
   * Atomically increment `key`; if the increment created it, give it
   * `windowMs` to live. Returns the new count and the milliseconds left.
   *
   * The expiry is set only on creation. A refused request must not push the
   * window out, or a caller could hold themselves locked out forever — or,
   * worse, the window would never end for the honest traffic behind the same
   * NAT.
   */
  incrementWindow(
    key: string,
    windowMs: number,
  ): Promise<{ count: number; ttlMs: number }>;

  /** Delete every key beginning with `prefix`. */
  deleteByPrefix(prefix: string): Promise<void>;
}

/**
 * The prefix every limiter key gets in the shared store.
 *
 * Namespaced because a Redis is rarely only ours, and because `reset()` deletes
 * by prefix: without one it would delete somebody else's keys, and a test suite
 * that can empty the production cache is worse than no test suite.
 */
export const REDIS_KEY_PREFIX = "rsvp:rl:";

export function createRedisRateLimitStore(
  redis: RedisCommands,
  prefix: string = REDIS_KEY_PREFIX,
): RateLimitStore {
  return {
    shared: true,
    name: "redis",

    async hit(key, rule, _now) {
      const { count, ttlMs } = await redis.incrementWindow(
        prefix + key,
        rule.windowMs,
      );

      if (count <= rule.limit) return { allowed: true, retryAfterSeconds: 0 };

      return {
        allowed: false,
        // At least a second: a sub-second answer rounds to 0, and
        // `retry-after: 0` reads as "go right ahead".
        retryAfterSeconds: Math.max(1, Math.ceil(ttlMs / 1000)),
      };
    },

    async reset() {
      await redis.deleteByPrefix(prefix);
    },
  };
}

interface Window {
  count: number;
  /** When this window ends, in epoch ms. */
  expiresAt: number;
}

/**
 * The most windows one set holds at once.
 *
 * Generous next to any honest load — tens of thousands of distinct tokens and
 * addresses inside one minute — and small enough that the map cannot be grown
 * into a memory problem.
 */
const MAX_WINDOWS = 10_000;

/**
 * Eviction goes down to a low-water mark rather than exactly to the cap, so the
 * sort is paid once per few thousand inserts instead of on every request once
 * the map is full.
 */
const EVICT_TO = Math.floor(MAX_WINDOWS * 0.9);

/**
 * Fixed windows in this process's memory.
 *
 * An object rather than module state, which is what makes "two instances do not
 * share counters" something a test can demonstrate rather than something to
 * take on trust — and the reason the contrast test in
 * `rate-limit-shared-store.test.ts` means anything.
 */
export class MemoryWindows {
  private readonly windows = new Map<string, Window>();
  private lastSweep = 0;

  hit(key: string, rule: RateLimitRule, now: number): RateLimitDecision {
    const existing = this.windows.get(key);

    if (!existing || existing.expiresAt <= now) {
      this.windows.set(key, { count: 1, expiresAt: now + rule.windowMs });
      this.sweep(now);
      return { allowed: true, retryAfterSeconds: 0 };
    }

    if (existing.count >= rule.limit) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(
          1,
          Math.ceil((existing.expiresAt - now) / 1000),
        ),
      };
    }

    existing.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }

  size(): number {
    return this.windows.size;
  }

  clear(): void {
    this.windows.clear();
    this.lastSweep = 0;
  }

  /**
   * Drop expired windows so a long-running process does not grow without
   * bound. Done on window creation rather than on a timer: no interval to
   * leak, and the cost is paid by whoever is making the traffic.
   *
   * The 60-second throttle on sweeping is what made this unbounded in
   * practice. Token buckets are keyed by the token presented, which is
   * caller-supplied and unbounded, so between two sweeps a guesser added one
   * permanent entry per guess — a minute of that at any real request rate is a
   * lot of map. The throttle is therefore bypassed whenever the map is over
   * its cap.
   *
   * If dropping expired windows is not enough, entries are evicted **lowest
   * count first**, tie-broken by soonest expiry. That ordering is the point: a
   * flood presents a new key per request, so its own entries all sit at count
   * 1 and are the first things thrown away, while a bucket at its limit — the
   * one actually throttling somebody — is the last. Evicting by expiry alone
   * would invert that, because a flood's entries are the *newest* and so the
   * longest lived, and a caller could clear the bucket that was throttling
   * them by flooding harder. That is a rate limiter you can switch off.
   */
  private sweep(now: number): void {
    const overCap = this.windows.size > MAX_WINDOWS;
    if (!overCap && now - this.lastSweep < 60_000) return;
    this.lastSweep = now;

    for (const [key, window] of this.windows) {
      if (window.expiresAt <= now) this.windows.delete(key);
    }

    if (this.windows.size <= MAX_WINDOWS) return;

    const ordered = [...this.windows].sort(
      (a, b) => a[1].count - b[1].count || a[1].expiresAt - b[1].expiresAt,
    );
    for (const [key] of ordered.slice(0, this.windows.size - EVICT_TO)) {
      this.windows.delete(key);
    }
  }
}

/**
 * Counters in this process's memory.
 *
 * Still the default, and still correct for one instance and for local
 * development, which is why it is not being deleted: nobody should need a
 * Redis running to work on this project or to run the suite.
 *
 * Each call gets its own counters. That is not a detail — it is what lets a
 * test hold two of these and show the multiplication of the effective limit
 * that this ticket exists to remove.
 */
export function createMemoryRateLimitStore(
  windows: MemoryWindows = new MemoryWindows(),
): RateLimitStore & { windows: MemoryWindows } {
  return {
    shared: false,
    name: "memory",
    windows,

    async hit(key, rule, now) {
      return windows.hit(key, rule, now);
    },

    async reset() {
      windows.clear();
    },
  };
}
