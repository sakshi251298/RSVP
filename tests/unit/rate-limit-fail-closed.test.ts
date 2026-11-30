import { describe, it, expect, vi, afterEach } from "vitest";
import {
  createLimiter,
  checkPublicWriteAsync,
  rateLimitAsync,
  setRateLimitStore,
  resetStoreFailureLog,
  STORE_FAILURE_RETRY_AFTER_SECONDS,
  PUBLIC_WRITE_LIMITS,
  type RateLimitRule,
} from "@/lib/rate-limit";
import { createRedisRateLimitStore } from "@/lib/rate-limit-store";
import { BrokenRedis, FakeRedis, HangingRedis } from "../helpers/fake-redis";

/**
 * The decision this file exists to pin down: when the shared store is
 * unreachable, requests are **refused**, not waved through.
 *
 * It is the thing most likely to be got wrong, because the instinct with a
 * cache is to carry on without it. That instinct is right for a cache and wrong
 * here. The endpoints behind this limiter are writes reachable with a link
 * alone, so the limiter is not an optimisation — it is the protection. "Allow
 * on error" means anyone who can make the store unreachable, or who waits for
 * it to be, gets no limit at all, and a window of unlimited attempts is exactly
 * what is worth having.
 *
 * The cost is real and is accepted knowingly: while the store is down, honest
 * households cannot answer. Hence a few seconds of retry-after rather than a
 * window, and a logged error rather than silence.
 */

const rule: RateLimitRule = { limit: 5, windowMs: 60_000 };
const request = () =>
  new Request("http://localhost/x", {
    headers: { "x-forwarded-for": "198.51.100.7" },
  });

afterEach(() => {
  setRateLimitStore(null);
  resetStoreFailureLog();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("an unreachable store refuses rather than allows", () => {
  it("refuses the very first request when the store rejects", async () => {
    const limiter = createLimiter(createRedisRateLimitStore(new BrokenRedis()), {
      onStoreFailure: () => {},
    });

    const decision = await limiter.hit("token:x", rule);

    expect(decision.allowed).toBe(false);
    expect(decision.retryAfterSeconds).toBe(STORE_FAILURE_RETRY_AFTER_SECONDS);
  });

  it("keeps refusing: an outage never accumulates an allowance", async () => {
    // The failure mode worth naming is a limiter that refuses once and then
    // quietly falls back to counters of its own, handing out a fresh allowance
    // per process. Twenty requests, all refused, no drift.
    const limiter = createLimiter(createRedisRateLimitStore(new BrokenRedis()), {
      onStoreFailure: () => {},
    });

    for (let i = 0; i < 20; i += 1) {
      expect((await limiter.hit("token:x", rule)).allowed).toBe(false);
    }
  });

  it("refuses a store that hangs instead of waiting on it forever", async () => {
    // A refused connection rejects; a dropped network does not reject at all.
    // Without a deadline the request would hang, and a request that never
    // completes is not failing closed, it is just broken.
    const limiter = createLimiter(createRedisRateLimitStore(new HangingRedis()), {
      timeoutMs: 20,
      onStoreFailure: () => {},
    });

    const decision = await limiter.hit("token:x", rule);

    expect(decision.allowed).toBe(false);
    expect(decision.retryAfterSeconds).toBe(STORE_FAILURE_RETRY_AFTER_SECONDS);
  });

  it("refuses the public write check as a whole, on either bucket", async () => {
    const limiter = createLimiter(createRedisRateLimitStore(new BrokenRedis()), {
      onStoreFailure: () => {},
    });

    const allowance = await limiter.checkPublicWrite(request(), "tok");

    expect(allowance.ok).toBe(false);
    if (!allowance.ok) {
      expect(allowance.retryAfterSeconds).toBe(
        STORE_FAILURE_RETRY_AFTER_SECONDS,
      );
    }
  });

  it("says so in the log, so the outage is not silent", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    setRateLimitStore(createRedisRateLimitStore(new BrokenRedis()));

    const decision = await rateLimitAsync("token:x", rule);

    expect(decision.allowed).toBe(false);
    expect(logged).toHaveBeenCalled();
    const message = logged.mock.calls[0].map(String).join(" ");
    // It has to say what is happening, not merely that something threw.
    expect(message).toMatch(/refus|clos/i);
  });

  it("does not log once per refused request", async () => {
    // Under load, an outage would otherwise produce the log volume of the
    // traffic itself, at the moment the logs are being read.
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    setRateLimitStore(createRedisRateLimitStore(new BrokenRedis()));

    for (let i = 0; i < 50; i += 1) await rateLimitAsync("token:x", rule);

    expect(logged).toHaveBeenCalledTimes(1);
  });

  it("recovers on its own once the store answers again", async () => {
    // Failing closed must be a state of the store, not a latch in the limiter:
    // a blip should stop costing anything the moment it is over.
    const redis = new FakeRedis();
    let broken = true;
    const flaky = {
      incrementWindow: (key: string, windowMs: number) =>
        broken
          ? Promise.reject(new Error("ECONNREFUSED"))
          : redis.incrementWindow(key, windowMs),
      deleteByPrefix: (prefix: string) => redis.deleteByPrefix(prefix),
    };
    const limiter = createLimiter(createRedisRateLimitStore(flaky), {
      onStoreFailure: () => {},
    });

    expect((await limiter.hit("token:x", rule)).allowed).toBe(false);

    broken = false;
    expect((await limiter.hit("token:x", rule)).allowed).toBe(true);
  });
});

describe("a store that cannot be configured also fails closed", () => {
  it("refuses every request when RATE_LIMIT_STORE is not a store we have", async () => {
    // The tempting behaviour here is to warn and use memory. That is the one
    // option that must not exist: the operator believes they have a shared
    // limit, nothing visible says otherwise, and the effective limit is
    // multiplied by the instance count.
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("RATE_LIMIT_STORE", "redis-ish");
    setRateLimitStore(null);

    const decision = await rateLimitAsync("token:x", rule);

    expect(decision.allowed).toBe(false);
  });

  it("refuses when redis is asked for without saying where it is", async () => {
    // This one runs the real adapter, not a double: asking for a shared store
    // and giving no address has no sensible reading, so it throws rather than
    // defaulting to localhost — and the throw becomes a refusal, not an
    // allowance.
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("RATE_LIMIT_STORE", "redis");
    vi.stubEnv("RATE_LIMIT_REDIS_URL", "");
    vi.stubEnv("REDIS_URL", "");
    setRateLimitStore(null);

    expect((await rateLimitAsync("token:x", rule)).allowed).toBe(false);
  });

  it("refuses when the real client cannot connect to the address given", async () => {
    // Also the real adapter and the real client, pointed at a port nothing is
    // listening on. The closest thing to a Redis outage that can be arranged
    // without a Redis, and the path a deployment takes when its cache is down.
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("RATE_LIMIT_STORE", "redis");
    vi.stubEnv("RATE_LIMIT_REDIS_URL", "redis://127.0.0.1:1");
    setRateLimitStore(null);

    const decision = await rateLimitAsync("token:x", rule);

    expect(decision.allowed).toBe(false);
    expect(decision.retryAfterSeconds).toBe(STORE_FAILURE_RETRY_AFTER_SECONDS);
  });

  it("refuses when the store cannot be reached, and retries building it later", async () => {
    // A Redis that is down at boot comes back. The first request must fail
    // closed; it must not also poison the process with a cached rejection so
    // that recovery needs a restart.
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("RATE_LIMIT_STORE", "redis-ish");
    setRateLimitStore(null);

    expect((await rateLimitAsync("token:x", rule)).allowed).toBe(false);

    vi.stubEnv("RATE_LIMIT_STORE", "memory");
    expect((await rateLimitAsync("token:x", rule)).allowed).toBe(true);
  });
});

describe("the limits themselves still hold on the async path", () => {
  it("refuses past the per-token limit and reports the window's remainder", async () => {
    setRateLimitStore(createRedisRateLimitStore(new FakeRedis()));

    for (let i = 0; i < PUBLIC_WRITE_LIMITS.perToken.limit; i += 1) {
      const allowance = await checkPublicWriteAsync(request(), "tok");
      expect(allowance.ok).toBe(true);
    }

    const refused = await checkPublicWriteAsync(request(), "tok");
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      // A real wait, and distinguishable from the store-failure answer.
      expect(refused.retryAfterSeconds).toBeGreaterThan(
        STORE_FAILURE_RETRY_AFTER_SECONDS,
      );
      expect(refused.retryAfterSeconds).toBeLessThanOrEqual(
        PUBLIC_WRITE_LIMITS.perToken.windowMs / 1000,
      );
    }
  });
});
