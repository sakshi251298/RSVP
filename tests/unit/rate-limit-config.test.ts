import { describe, it, expect, vi, afterEach } from "vitest";
import {
  RATE_LIMIT_STORES,
  configuredStoreName,
  isSharedStoreConfigured,
  warnIfRateLimiterIsNotShared,
} from "@/lib/rate-limit";

/**
 * Which store is in force is a deployment decision, and the only way anyone
 * finds out what they chose is what this module says at boot. These tests are
 * about that: the default is the one that needs no infrastructure, a shared
 * store is asked for explicitly, and a value nobody recognises is never read
 * as "do the per-process thing".
 */

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("choosing a store", () => {
  it("defaults to memory so the suite and local dev need no Redis", () => {
    vi.stubEnv("RATE_LIMIT_STORE", "");
    expect(configuredStoreName()).toBe("memory");
    expect(isSharedStoreConfigured()).toBe(false);
  });

  it("treats the setting as case- and whitespace-insensitive", () => {
    // Values arrive from shell scripts and dashboards; a trailing space should
    // not silently become an unusable store.
    vi.stubEnv("RATE_LIMIT_STORE", "  Redis ");
    expect(configuredStoreName()).toBe("redis");
    expect(isSharedStoreConfigured()).toBe(true);
  });

  it("offers memory and redis, and nothing else", () => {
    expect([...RATE_LIMIT_STORES]).toEqual(["memory", "redis"]);
  });
});

describe("what the startup warning says", () => {
  it("stays quiet when a shared store is configured", () => {
    // The acceptance criterion: the warning exists because counters were
    // per-process. Configure a store that is not, and there is nothing to warn
    // about — in production or anywhere else.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RATE_LIMIT_STORE", "redis");

    warnIfRateLimiterIsNotShared();

    expect(warn).not.toHaveBeenCalled();
  });

  it("points at the shared store when warning about memory", () => {
    // A warning that describes a problem without naming the fix gets read once
    // and then ignored.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("RATE_LIMIT_STORE", "");

    warnIfRateLimiterIsNotShared();

    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0].join(" ")).toMatch(/RATE_LIMIT_STORE=redis/);
  });

  it("warns about an unrecognised value in every environment", () => {
    // Not a style note: the async path refuses every request until this is
    // fixed, so the operator should hear it at boot and not from a 429 graph.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("RATE_LIMIT_STORE", "rediss");

    warnIfRateLimiterIsNotShared();

    expect(warn).toHaveBeenCalledOnce();
    const message = warn.mock.calls[0].join(" ");
    expect(message).toMatch(/rediss/);
    expect(message).toMatch(/refus/i);
  });
});
