import type { RedisCommands } from "@/lib/rate-limit-store";

/**
 * A stand-in for Redis that implements the one guarantee the limiter actually
 * depends on: `incrementWindow` is an atomic counter-with-expiry that every
 * holder of the same instance sees.
 *
 * This is a fake of the *store*, not of the limiter. The window arithmetic, the
 * decision, the key scoping and the fail-closed handling all run for real
 * against it. What it does not prove is that the real adapter's Lua script
 * behaves this way on a real server — that needs a Redis, and
 * `rate-limit-redis.test.ts` is skipped without one.
 *
 * Giving one instance of this to two separately constructed limiters is the
 * test-shaped version of two app instances pointed at one Redis: neither
 * limiter holds any counter of its own, so anything that holds across them
 * holds across processes for the same reason.
 */
export class FakeRedis implements RedisCommands {
  private readonly entries = new Map<string, { count: number; expiresAt: number }>();

  /** Replaceable so window expiry is testable as an argument, not by waiting. */
  now: () => number = () => Date.now();

  /** Every call made, so a test can show work was delegated and not cached. */
  calls = 0;

  async incrementWindow(
    key: string,
    windowMs: number,
  ): Promise<{ count: number; ttlMs: number }> {
    this.calls += 1;
    const now = this.now();
    const existing = this.entries.get(key);

    if (!existing || existing.expiresAt <= now) {
      // INCR on a missing key creates it at 1; PEXPIRE then dates the window.
      const fresh = { count: 1, expiresAt: now + windowMs };
      this.entries.set(key, fresh);
      return { count: 1, ttlMs: windowMs };
    }

    // A refused request still increments the counter but never touches the
    // expiry, which is what the Lua script does and what makes the window
    // fixed rather than a penalty box.
    existing.count += 1;
    return { count: existing.count, ttlMs: existing.expiresAt - now };
  }

  async deleteByPrefix(prefix: string): Promise<void> {
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(prefix)) this.entries.delete(key);
    }
  }

  /** What is held right now, for assertions about reset. */
  size(): number {
    return this.entries.size;
  }
}

/** A store that is reachable but broken: every call rejects. */
export class BrokenRedis implements RedisCommands {
  constructor(private readonly reason = "ECONNREFUSED 127.0.0.1:6379") {}

  async incrementWindow(): Promise<{ count: number; ttlMs: number }> {
    throw new Error(this.reason);
  }

  async deleteByPrefix(): Promise<void> {
    throw new Error(this.reason);
  }
}

/** A store that accepts the call and never answers: an outage that hangs. */
export class HangingRedis implements RedisCommands {
  incrementWindow(): Promise<{ count: number; ttlMs: number }> {
    return new Promise(() => {});
  }

  deleteByPrefix(): Promise<void> {
    return new Promise(() => {});
  }
}
