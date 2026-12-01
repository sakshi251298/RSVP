import { describe, it, expect, afterEach, vi } from "vitest";
import { POST as SIGN_IN } from "@/app/api/v1/auth/signin/route";
import { SIGN_IN_LIMITS, checkSignIn } from "@/auth/signin-limit";
import {
  STORE_FAILURE_RETRY_AFTER_SECONDS,
  resetStoreFailureLog,
  setRateLimitStore,
  windowCount,
} from "@/lib/rate-limit";
import {
  REDIS_KEY_PREFIX,
  createRedisRateLimitStore,
  type RedisCommands,
} from "@/lib/rate-limit-store";
import { BrokenRedis, FakeRedis } from "../helpers/fake-redis";

/**
 * Sign-in throttling counts in the shared store, and refuses when it cannot.
 *
 * The gap this file closes: the shared store arrived with `rateLimitAsync`,
 * but sign-in was built on the synchronous `rateLimit`, which counts in this
 * process whatever `RATE_LIMIT_STORE` says. So with Redis configured, RSVP
 * submission was limited across instances and signing in was not — the
 * effective limit multiplied by the instance count, on the one endpoint where
 * password guessing happens.
 *
 * Two things therefore need pinning down, and neither is visible from an HTTP
 * status alone:
 *
 *   - **both** buckets reach the store, because either one left behind leaves
 *     half the attack unlimited per instance — per-email alone leaves a spray
 *     free, per-IP alone leaves a distributed attack on one named account
 *     free; and
 *   - an unreachable store **refuses**, as the public write endpoints already
 *     do, rather than handing out a window of unlimited guessing.
 *
 * `windowCount()` — the size of the in-process map — is asserted to be zero in
 * the first case. That is the assertion that actually fails if a bucket is
 * returned to the synchronous path: the HTTP behaviour would look identical in
 * a single-process test suite, which is exactly why this regressed unnoticed.
 */

/** A store that records the keys it is asked about, and otherwise behaves. */
class RecordingRedis implements RedisCommands {
  readonly keys: string[] = [];

  constructor(private readonly inner: FakeRedis = new FakeRedis()) {}

  incrementWindow(key: string, windowMs: number) {
    this.keys.push(key);
    return this.inner.incrementWindow(key, windowMs);
  }

  deleteByPrefix(prefix: string) {
    return this.inner.deleteByPrefix(prefix);
  }
}

/**
 * A store that works for one bucket and is broken for the other.
 *
 * The case a single BrokenRedis cannot see: the address is checked first, so if
 * only the per-IP bucket were on the store, a wholly broken store would still
 * refuse and the test would pass with the email bucket sitting in memory.
 */
class BrokenForEmailKeys implements RedisCommands {
  constructor(private readonly inner: FakeRedis = new FakeRedis()) {}

  incrementWindow(key: string, windowMs: number) {
    if (key.includes("signin-email:")) {
      throw new Error("ECONNREFUSED 127.0.0.1:6379");
    }
    return this.inner.incrementWindow(key, windowMs);
  }

  async deleteByPrefix(prefix: string) {
    await this.inner.deleteByPrefix(prefix);
  }
}

const KEYS = {
  ip: `${REDIS_KEY_PREFIX}signin-ip:`,
  email: `${REDIS_KEY_PREFIX}signin-email:`,
};

/** A bare request carrying an address a trusted proxy would have appended. */
const fromIp = (ip: string) =>
  new Request("http://localhost/api/v1/auth/signin", {
    method: "POST",
    headers: { "x-forwarded-for": ip },
  });

const EMAIL = "shared@example.test";

afterEach(() => {
  setRateLimitStore(null);
  resetStoreFailureLog();
  vi.restoreAllMocks();
});

describe("both sign-in buckets count in the shared store", () => {
  it("asks the store about the address and about the email", async () => {
    const redis = new RecordingRedis();
    setRateLimitStore(createRedisRateLimitStore(redis));

    expect((await checkSignIn(fromIp("198.51.100.4"), EMAIL)).ok).toBe(true);

    expect(redis.keys.filter((k) => k.startsWith(KEYS.ip))).toHaveLength(1);
    expect(redis.keys.filter((k) => k.startsWith(KEYS.email))).toHaveLength(1);
    // Nothing was counted in this process: no bucket left on the sync path.
    expect(windowCount()).toBe(0);
  });

  it("enforces the per-email limit out of the store, from many addresses", async () => {
    const redis = new RecordingRedis();
    setRateLimitStore(createRedisRateLimitStore(redis));

    // A different address each time: the distributed attack on one account,
    // which only the per-email bucket can see.
    for (let i = 0; i < SIGN_IN_LIMITS.perEmail.limit; i += 1) {
      const allowed = await checkSignIn(fromIp(`198.51.100.${10 + i}`), EMAIL);
      expect(allowed.ok).toBe(true);
    }

    const refused = await checkSignIn(fromIp("198.51.100.99"), EMAIL);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      // A real wait, distinguishable from the store-failure answer.
      expect(refused.retryAfterSeconds).toBeGreaterThan(
        STORE_FAILURE_RETRY_AFTER_SECONDS,
      );
    }
    expect(windowCount()).toBe(0);
  });

  it("enforces the per-IP limit out of the store, across many accounts", async () => {
    const redis = new RecordingRedis();
    setRateLimitStore(createRedisRateLimitStore(redis));

    // Every attempt a different account, so the per-email bucket never sees
    // two of anything: the spray, which only the per-IP bucket can stop.
    const attacker = "203.0.113.9";
    for (let i = 0; i < SIGN_IN_LIMITS.perIp.limit; i += 1) {
      const allowed = await checkSignIn(fromIp(attacker), `v-${i}@example.test`);
      expect(allowed.ok).toBe(true);
    }

    expect((await checkSignIn(fromIp(attacker), "v-last@example.test")).ok).toBe(
      false,
    );
    expect(windowCount()).toBe(0);
  });

  it("still heals on its own when the store's window rolls", async () => {
    // The lockout the per-email bucket causes is only acceptable because it is
    // temporary and needs nobody to intervene — there is no unlock button in
    // this app. Moving the counters must not change that, and now it is the
    // store's clock that ends the window, not the caller's.
    const inner = new FakeRedis();
    const t = 1_700_000_000_000;
    inner.now = () => t;
    setRateLimitStore(createRedisRateLimitStore(inner));

    for (let i = 0; i < SIGN_IN_LIMITS.perEmail.limit; i += 1) {
      expect((await checkSignIn(fromIp("203.0.113.20"), EMAIL)).ok).toBe(true);
    }
    expect((await checkSignIn(fromIp("203.0.113.20"), EMAIL)).ok).toBe(false);

    inner.now = () => t + SIGN_IN_LIMITS.perEmail.windowMs + 1_000;
    expect((await checkSignIn(fromIp("203.0.113.20"), EMAIL)).ok).toBe(true);
  });

  it("does not let a flood's excess deepen the lockout, on the store path too", async () => {
    // The address is checked first, so an attempt refused on the address is
    // never charged to the email: a host flooding one person's address burns
    // that person's allowance once and then only its own.
    setRateLimitStore(createRedisRateLimitStore(new FakeRedis()));

    let charged = 0;
    for (let i = 0; i < SIGN_IN_LIMITS.perIp.limit + 50; i += 1) {
      if ((await checkSignIn(fromIp("203.0.113.30"), EMAIL)).ok) charged += 1;
    }

    expect(charged).toBe(SIGN_IN_LIMITS.perEmail.limit);
  });
});

describe("an unreachable store refuses a sign-in rather than allowing it", () => {
  it("refuses the very first attempt", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    setRateLimitStore(createRedisRateLimitStore(new BrokenRedis()));

    const allowed = await checkSignIn(fromIp("198.51.100.7"), EMAIL);

    expect(allowed.ok).toBe(false);
    if (!allowed.ok) {
      expect(allowed.retryAfterSeconds).toBe(STORE_FAILURE_RETRY_AFTER_SECONDS);
    }
    expect(logged).toHaveBeenCalled();
  });

  it("keeps refusing: an outage never accumulates an allowance", async () => {
    // The failure worth naming is a limiter that refuses once and then quietly
    // falls back to counters of its own, handing out a fresh allowance per
    // process — which is the bug this ticket is about, in a different costume.
    vi.spyOn(console, "error").mockImplementation(() => {});
    setRateLimitStore(createRedisRateLimitStore(new BrokenRedis()));

    for (let i = 0; i < SIGN_IN_LIMITS.perEmail.limit + 5; i += 1) {
      expect((await checkSignIn(fromIp("198.51.100.8"), EMAIL)).ok).toBe(false);
    }
  });

  it("refuses when only the email bucket's store call fails", async () => {
    // The address is checked first and succeeds here, so this is refused only
    // if the per-email bucket is genuinely asking the store as well.
    vi.spyOn(console, "error").mockImplementation(() => {});
    setRateLimitStore(createRedisRateLimitStore(new BrokenForEmailKeys()));

    const allowed = await checkSignIn(fromIp("198.51.100.9"), EMAIL);

    expect(allowed.ok).toBe(false);
    if (!allowed.ok) {
      expect(allowed.retryAfterSeconds).toBe(STORE_FAILURE_RETRY_AFTER_SECONDS);
    }
  });

  it("answers 429 at the route, with no session handed out", async () => {
    // End to end, because the thing that matters is what a guesser receives:
    // not a 401 they can keep collecting, and never a cookie.
    vi.spyOn(console, "error").mockImplementation(() => {});
    setRateLimitStore(createRedisRateLimitStore(new BrokenRedis()));

    const response = await SIGN_IN(
      new Request("http://localhost:3000/api/v1/auth/signin", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "198.51.100.11",
        },
        body: JSON.stringify({ email: EMAIL, password: "whatever-it-is" }),
      }),
    );

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe(
      String(STORE_FAILURE_RETRY_AFTER_SECONDS),
    );
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});
