import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { RedisClientType } from "redis";
import { createLimiter, type RateLimitRule } from "@/lib/rate-limit";
import {
  createRedisRateLimitStore,
  type RedisCommands,
} from "@/lib/rate-limit-store";
import { redisCommands } from "@/lib/rate-limit-redis";

/**
 * The contract against a real Redis.
 *
 * Everything else in this suite exercises the limiter against a test double of
 * the store. That double implements the same guarantee and is where the window
 * arithmetic, the decision and the fail-closed handling are proved — but it
 * cannot prove that the *Lua script* in `lib/rate-limit-redis` has those
 * semantics on a real server, and in particular it cannot prove atomicity,
 * because single-threaded JavaScript is atomic for free. A fake that is atomic
 * by accident of its host language says nothing about a script that is not.
 *
 * So this file is gated and skipped when there is no server, rather than
 * quietly reduced to a fake and counted as a pass:
 *
 *     docker run -d -p 6379:6379 redis:7-alpine
 *     RATE_LIMIT_TEST_REDIS_URL=redis://127.0.0.1:6379 pnpm test
 *
 * If the suite reports this file skipped, the real adapter is unverified. That
 * is the honest state to be in, and it is visible rather than assumed.
 */

const url = process.env.RATE_LIMIT_TEST_REDIS_URL?.trim();
const prefix = `rsvp:rl:test:${process.pid}:`;
const rule: RateLimitRule = { limit: 5, windowMs: 2_000 };

describe.skipIf(!url)("against a real Redis", () => {
  // Two clients, not one: the thing being demonstrated is that two independent
  // connections — which is what two app instances have — count against one
  // bucket.
  let clientA: RedisClientType | undefined;
  let clientB: RedisClientType | undefined;
  let commandsA: RedisCommands;
  let commandsB: RedisCommands;

  beforeAll(async () => {
    const { createClient } = await import("redis");
    const connect = async (): Promise<RedisClientType> => {
      const client = createClient({ url }) as RedisClientType;
      client.on("error", () => {});
      await client.connect();
      return client;
    };

    clientA = await connect();
    clientB = await connect();
    commandsA = redisCommands(clientA);
    commandsB = redisCommands(clientB);
    await commandsA.deleteByPrefix(prefix);
  });

  afterAll(async () => {
    if (commandsA) await commandsA.deleteByPrefix(prefix);
    await clientA?.quit();
    await clientB?.quit();
  });

  it("holds one limit across two connections", async () => {
    const a = createLimiter(createRedisRateLimitStore(commandsA, prefix));
    const b = createLimiter(createRedisRateLimitStore(commandsB, prefix));
    const key = `cross:${Date.now()}`;

    for (let i = 0; i < rule.limit; i += 1) {
      const limiter = i % 2 === 0 ? a : b;
      expect((await limiter.hit(key, rule)).allowed).toBe(true);
    }

    expect((await a.hit(key, rule)).allowed).toBe(false);
    expect((await b.hit(key, rule)).allowed).toBe(false);
  });

  it("allows exactly the limit under concurrency", async () => {
    // The test the fake cannot do. A read-then-write implementation passes
    // every serial test above and fails this one, which is the whole reason
    // the increment is a single script.
    const a = createLimiter(createRedisRateLimitStore(commandsA, prefix));
    const b = createLimiter(createRedisRateLimitStore(commandsB, prefix));
    const key = `concurrent:${Date.now()}`;

    const attempts = await Promise.all(
      Array.from({ length: rule.limit * 4 }, (_, i) =>
        (i % 2 === 0 ? a : b).hit(key, rule),
      ),
    );

    expect(attempts.filter((d) => d.allowed)).toHaveLength(rule.limit);
  });

  it("opens a new window when the old one expires, and not before", async () => {
    const limiter = createLimiter(createRedisRateLimitStore(commandsA, prefix));
    const key = `window:${Date.now()}`;

    for (let i = 0; i < rule.limit; i += 1) await limiter.hit(key, rule);
    expect((await limiter.hit(key, rule)).allowed).toBe(false);

    // Retrying throughout must not push the window out.
    const deadline = Date.now() + rule.windowMs + 250;
    while (Date.now() < deadline) {
      await limiter.hit(key, rule);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    expect((await limiter.hit(key, rule)).allowed).toBe(true);
  });

  it("clears only its own keys on reset", async () => {
    const store = createRedisRateLimitStore(commandsA, prefix);
    const limiter = createLimiter(store);

    await limiter.hit("reset:mine", rule);
    // A key belonging to somebody else's use of the same server.
    await commandsB.incrementWindow("rsvp:rl:test:other:key", 60_000);

    await store.reset();

    expect((await limiter.hit("reset:mine", rule)).allowed).toBe(true);
    const other = await commandsB.incrementWindow(
      "rsvp:rl:test:other:key",
      60_000,
    );
    expect(other.count).toBe(2);

    await commandsB.deleteByPrefix("rsvp:rl:test:other:");
  });
});
