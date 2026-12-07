import { describe, it, expect, afterEach, vi } from "vitest";
import { POST as REQUEST_RESET } from "@/app/api/v1/auth/password-reset/route";
import {
  PASSWORD_RESET_LIMITS,
  checkPasswordResetRequest,
} from "@/auth/reset-limit";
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
 * Reset-request throttling counts in the shared store, and refuses when it
 * cannot reach it.
 *
 * The same file `signin-limit-store.test.ts` is, for the same reason and
 * against the same trap. Neither of the two things below is visible from an
 * HTTP status in a single-process suite, which is precisely how sign-in came to
 * be limited per process without anybody noticing:
 *
 *   - **both** buckets must reach the store, because either one left on the
 *     synchronous path leaves half the abuse unlimited per instance — per
 *     address alone leaves a flood across many addresses free, per IP alone
 *     leaves a distributed flood at one person's inbox free; and
 *   - an unreachable store must **refuse**, because the thing on the other side
 *     of this limit is somebody else's inbox and this domain's sending
 *     reputation, and "allow on error" hands both to anyone who can make the
 *     store unreachable.
 *
 * `windowCount()` — the size of the in-process map — is what actually fails if
 * a bucket is quietly returned to `rateLimit`.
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
 * Broken for the address bucket only.
 *
 * The case a wholly broken store cannot see: the IP is checked first, so if
 * only that bucket were on the store a total outage would still refuse, and the
 * per-address bucket could be sitting in memory with the test none the wiser.
 */
class BrokenForAddressKeys implements RedisCommands {
  constructor(private readonly inner: FakeRedis = new FakeRedis()) {}

  incrementWindow(key: string, windowMs: number) {
    if (key.includes("password-reset-email:")) {
      throw new Error("ECONNREFUSED 127.0.0.1:6379");
    }
    return this.inner.incrementWindow(key, windowMs);
  }

  async deleteByPrefix(prefix: string) {
    await this.inner.deleteByPrefix(prefix);
  }
}

const KEYS = {
  ip: `${REDIS_KEY_PREFIX}password-reset-ip:`,
  address: `${REDIS_KEY_PREFIX}password-reset-email:`,
};

const fromIp = (ip: string) =>
  new Request("http://localhost/api/v1/auth/password-reset", {
    method: "POST",
    headers: { "x-forwarded-for": ip },
  });

const EMAIL = "shared@example.test";

afterEach(() => {
  setRateLimitStore(null);
  resetStoreFailureLog();
  vi.restoreAllMocks();
});

describe("both reset-request buckets count in the shared store", () => {
  it("asks the store about the address and about the IP", async () => {
    const redis = new RecordingRedis();
    setRateLimitStore(createRedisRateLimitStore(redis));

    expect(
      (await checkPasswordResetRequest(fromIp("198.51.100.4"), EMAIL)).ok,
    ).toBe(true);

    expect(redis.keys.filter((k) => k.startsWith(KEYS.ip))).toHaveLength(1);
    expect(redis.keys.filter((k) => k.startsWith(KEYS.address))).toHaveLength(1);
    // Nothing counted in this process: no bucket left on the sync path.
    expect(windowCount()).toBe(0);
  });

  it("enforces the per-address limit out of the store, from many hosts", async () => {
    setRateLimitStore(createRedisRateLimitStore(new FakeRedis()));

    // A different host each time, so the per-IP bucket never sees two of
    // anything: the distributed flood at one inbox.
    for (let i = 0; i < PASSWORD_RESET_LIMITS.perAddress.limit; i += 1) {
      expect(
        (await checkPasswordResetRequest(fromIp(`198.51.100.${10 + i}`), EMAIL))
          .ok,
      ).toBe(true);
    }

    const refused = await checkPasswordResetRequest(
      fromIp("198.51.100.99"),
      EMAIL,
    );
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      // A real wait, distinguishable from the store-failure answer.
      expect(refused.retryAfterSeconds).toBeGreaterThan(
        STORE_FAILURE_RETRY_AFTER_SECONDS,
      );
    }
    expect(windowCount()).toBe(0);
  });

  it("enforces the per-IP limit out of the store, across many addresses", async () => {
    setRateLimitStore(createRedisRateLimitStore(new FakeRedis()));
    const attacker = "203.0.113.9";

    for (let i = 0; i < PASSWORD_RESET_LIMITS.perIp.limit; i += 1) {
      expect(
        (await checkPasswordResetRequest(fromIp(attacker), `v-${i}@example.test`))
          .ok,
      ).toBe(true);
    }

    expect(
      (await checkPasswordResetRequest(fromIp(attacker), "v-last@example.test"))
        .ok,
    ).toBe(false);
    expect(windowCount()).toBe(0);
  });

  it("keys the address bucket on the folded form", async () => {
    const redis = new RecordingRedis();
    setRateLimitStore(createRedisRateLimitStore(redis));

    // Otherwise the per-address limit is bypassed with the shift key, which is
    // not a high bar, and the bucket would not match the lookup either.
    await checkPasswordResetRequest(fromIp("198.51.100.5"), "  ADA@Example.TEST ");
    await checkPasswordResetRequest(fromIp("198.51.100.6"), "ada@example.test");

    const addressKeys = redis.keys.filter((k) => k.startsWith(KEYS.address));
    expect(new Set(addressKeys).size).toBe(1);
  });

  it("heals on its own when the window rolls", async () => {
    // The only thing that makes a per-address limit acceptable on an endpoint
    // anybody can reach is that it ends by itself — there is no unlock button
    // in this app.
    const inner = new FakeRedis();
    const t = 1_700_000_000_000;
    inner.now = () => t;
    setRateLimitStore(createRedisRateLimitStore(inner));

    for (let i = 0; i < PASSWORD_RESET_LIMITS.perAddress.limit; i += 1) {
      expect(
        (await checkPasswordResetRequest(fromIp("203.0.113.20"), EMAIL)).ok,
      ).toBe(true);
    }
    expect(
      (await checkPasswordResetRequest(fromIp("203.0.113.20"), EMAIL)).ok,
    ).toBe(false);

    inner.now = () => t + PASSWORD_RESET_LIMITS.perAddress.windowMs + 1_000;
    expect(
      (await checkPasswordResetRequest(fromIp("203.0.113.20"), EMAIL)).ok,
    ).toBe(true);
  });

  it("does not let a flood's excess deepen the per-address block", async () => {
    // The IP is checked first, so a request refused on the IP is never charged
    // to the address: a host flooding one person burns that person's allowance
    // once and then only its own.
    setRateLimitStore(createRedisRateLimitStore(new FakeRedis()));

    let charged = 0;
    for (let i = 0; i < PASSWORD_RESET_LIMITS.perIp.limit + 50; i += 1) {
      if ((await checkPasswordResetRequest(fromIp("203.0.113.30"), EMAIL)).ok) {
        charged += 1;
      }
    }

    expect(charged).toBe(PASSWORD_RESET_LIMITS.perAddress.limit);
  });
});

describe("an unreachable store refuses a reset request rather than allowing it", () => {
  it("refuses the very first request", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    setRateLimitStore(createRedisRateLimitStore(new BrokenRedis()));

    const allowed = await checkPasswordResetRequest(
      fromIp("198.51.100.7"),
      EMAIL,
    );

    expect(allowed.ok).toBe(false);
    if (!allowed.ok) {
      expect(allowed.retryAfterSeconds).toBe(STORE_FAILURE_RETRY_AFTER_SECONDS);
    }
    expect(logged).toHaveBeenCalled();
  });

  it("keeps refusing: an outage never accumulates an allowance", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    setRateLimitStore(createRedisRateLimitStore(new BrokenRedis()));

    for (let i = 0; i < PASSWORD_RESET_LIMITS.perAddress.limit + 5; i += 1) {
      expect(
        (await checkPasswordResetRequest(fromIp("198.51.100.8"), EMAIL)).ok,
      ).toBe(false);
    }
  });

  it("refuses when only the address bucket's store call fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    setRateLimitStore(createRedisRateLimitStore(new BrokenForAddressKeys()));

    const allowed = await checkPasswordResetRequest(
      fromIp("198.51.100.9"),
      EMAIL,
    );

    expect(allowed.ok).toBe(false);
  });

  it("answers 429 at the route, and sends nothing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    setRateLimitStore(createRedisRateLimitStore(new BrokenRedis()));

    const response = await REQUEST_RESET(
      new Request("http://localhost:3000/api/v1/auth/password-reset", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-forwarded-for": "198.51.100.11",
        },
        body: JSON.stringify({ email: EMAIL }),
      }),
    );

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe(
      String(STORE_FAILURE_RETRY_AFTER_SECONDS),
    );
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});
