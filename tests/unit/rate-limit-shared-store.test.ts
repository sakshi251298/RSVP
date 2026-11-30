import { describe, it, expect } from "vitest";
import { createLimiter, type RateLimitRule } from "@/lib/rate-limit";
import {
  createMemoryRateLimitStore,
  createRedisRateLimitStore,
} from "@/lib/rate-limit-store";
import { FakeRedis } from "../helpers/fake-redis";

/**
 * The bug this file is about: counters in a module-level Map are per-process,
 * so behind N instances the effective limit is N times what the code says. The
 * tests below are written as two separately constructed limiters answering the
 * same traffic in turn — which is what a round-robin load balancer produces —
 * and they are the reason the store is an interface rather than a Map.
 */

const rule: RateLimitRule = { limit: 4, windowMs: 60_000 };

describe("a shared store holds one limit across instances", () => {
  it("counts requests split between two limiters against one bucket", async () => {
    const redis = new FakeRedis();
    const a = createLimiter(createRedisRateLimitStore(redis));
    const b = createLimiter(createRedisRateLimitStore(redis));

    // Four requests, alternating instances: within the limit however they land.
    expect((await a.hit("token:x", rule)).allowed).toBe(true);
    expect((await b.hit("token:x", rule)).allowed).toBe(true);
    expect((await a.hit("token:x", rule)).allowed).toBe(true);
    expect((await b.hit("token:x", rule)).allowed).toBe(true);

    // The fifth is refused, and refused by *either* instance: neither is
    // holding a count of its own.
    const fromA = await a.hit("token:x", rule);
    const fromB = await b.hit("token:x", rule);
    expect(fromA.allowed).toBe(false);
    expect(fromB.allowed).toBe(false);
    expect(fromA.retryAfterSeconds).toBeGreaterThan(0);
  });

  it("is the behaviour in-memory stores do not have", async () => {
    // The contrast is the point: the same traffic against per-process stores
    // is allowed twice over, which is the production bug in one assertion.
    const a = createLimiter(createMemoryRateLimitStore());
    const b = createLimiter(createMemoryRateLimitStore());

    for (let i = 0; i < rule.limit; i += 1) {
      expect((await a.hit("token:x", rule)).allowed).toBe(true);
    }
    expect((await a.hit("token:x", rule)).allowed).toBe(false);

    // Instance b has seen nothing, so it grants a whole second allowance.
    for (let i = 0; i < rule.limit; i += 1) {
      expect((await b.hit("token:x", rule)).allowed).toBe(true);
    }
  });

  it("keeps separate keys separate across instances", async () => {
    const redis = new FakeRedis();
    const a = createLimiter(createRedisRateLimitStore(redis));
    const b = createLimiter(createRedisRateLimitStore(redis));

    for (let i = 0; i < rule.limit; i += 1) {
      await a.hit("token:spent", rule);
    }

    expect((await b.hit("token:spent", rule)).allowed).toBe(false);
    expect((await b.hit("token:fresh", rule)).allowed).toBe(true);
  });

  it("opens a new window across instances when the old one expires", async () => {
    const redis = new FakeRedis();
    const t = 1_700_000_000_000;
    redis.now = () => t;

    const a = createLimiter(createRedisRateLimitStore(redis));
    const b = createLimiter(createRedisRateLimitStore(redis));

    for (let i = 0; i < rule.limit; i += 1) await a.hit("token:x", rule);
    expect((await b.hit("token:x", rule)).allowed).toBe(false);

    // A refusal must not have extended the window.
    redis.now = () => t + rule.windowMs;
    expect((await b.hit("token:x", rule)).allowed).toBe(true);
  });

  it("reports retry-after from the store's clock, not the caller's", async () => {
    // Why this matters: instances do not share a clock, and the one thing that
    // must agree between them is when the window ends. The shared store's
    // expiry is the single answer, so a limiter with a wrong local clock still
    // reports the right wait.
    const redis = new FakeRedis();
    const t = 1_700_000_000_000;
    redis.now = () => t + 30_000;

    const limiter = createLimiter(createRedisRateLimitStore(redis));
    for (let i = 0; i < rule.limit; i += 1) await limiter.hit("token:x", rule);

    // Hit again 20s into the window, but tell the limiter it is some other day.
    redis.now = () => t + 50_000;
    const refused = await limiter.hit("token:x", rule, 0);

    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBe(40);
  });
});
