import { describe, it, expect, afterEach, vi } from "vitest";
import {
  clientIp,
  rateLimit,
  resetRateLimits,
  windowCount,
  warnIfRateLimiterIsNotShared,
} from "@/lib/rate-limit";

/**
 * Trust in `x-forwarded-for` has to be configured, not assumed.
 *
 * `clientIp` took the first XFF entry unconditionally. That entry is written by
 * whoever is calling: nothing stops a client sending
 * `x-forwarded-for: <random>` and getting a fresh bucket for every request, so
 * the per-IP limit — the one bucket that is supposed to catch a caller walking
 * the token space — never tripped at all. A per-token limit cannot see a
 * guesser, because every guess is a new token, so the IP bucket was the whole
 * defence and it was free to bypass.
 *
 * The header is only as trustworthy as the proxy in front, and how many proxies
 * are in front is a deployment fact the process cannot infer. So it is declared:
 * TRUSTED_PROXY_HOPS, default 0 — trust nothing.
 */

const KEY = "TRUSTED_PROXY_HOPS";
const original = process.env[KEY];

afterEach(() => {
  if (original === undefined) delete process.env[KEY];
  else process.env[KEY] = original;
  vi.restoreAllMocks();
});

const hops = (n: string | undefined) => {
  if (n === undefined) delete process.env[KEY];
  else process.env[KEY] = n;
};

const ipOf = (headers: Record<string, string>) =>
  clientIp(new Request("http://localhost/x", { headers }));

describe("with no trusted proxies (the default)", () => {
  it("ignores x-forwarded-for entirely", () => {
    hops(undefined);

    // In front of no proxy the header is pure client input. Reading it would
    // hand the caller the key to their own bucket.
    expect(ipOf({ "x-forwarded-for": "203.0.113.7" })).toBe("unknown");
    expect(ipOf({ "x-forwarded-for": "1.1.1.1, 2.2.2.2, 3.3.3.3" })).toBe("unknown");
    expect(ipOf({ "x-real-ip": "203.0.113.9" })).toBe("unknown");
    expect(ipOf({})).toBe("unknown");
  });

  it("puts a header-rotating caller in one shared bucket", () => {
    hops("0");
    resetRateLimits();
    const rule = { limit: 3, windowMs: 60_000 };
    const t = 1_000_000;

    // The bypass, exactly as it was reported: a new XFF value every request.
    const attempt = (i: number) =>
      rateLimit(
        `ip:${clientIp(
          new Request("http://localhost/x", {
            headers: { "x-forwarded-for": `203.0.113.${i}` },
          }),
        )}`,
        rule,
        t,
      ).allowed;

    expect(attempt(1)).toBe(true);
    expect(attempt(2)).toBe(true);
    expect(attempt(3)).toBe(true);
    // Under the old behaviour each of these was a brand new bucket and the
    // limit never tripped.
    expect(attempt(4)).toBe(false);
    expect(attempt(5)).toBe(false);
  });

  it("explicitly configured 0 behaves the same as unset", () => {
    hops("0");
    expect(ipOf({ "x-forwarded-for": "203.0.113.7" })).toBe("unknown");
  });
});

describe("with trusted proxies declared", () => {
  it("reads the Nth entry from the right", () => {
    const xff = { "x-forwarded-for": "203.0.113.7, 70.41.3.18, 150.172.238.178" };

    // One trusted hop: the rightmost entry was written by that proxy and names
    // the peer that reached it. Everything to its left is client-supplied.
    hops("1");
    expect(ipOf(xff)).toBe("150.172.238.178");

    hops("2");
    expect(ipOf(xff)).toBe("70.41.3.18");

    hops("3");
    expect(ipOf(xff)).toBe("203.0.113.7");
  });

  it("trims whitespace around the entry it picks", () => {
    hops("1");
    expect(ipOf({ "x-forwarded-for": "203.0.113.7,   150.172.238.178   " })).toBe(
      "150.172.238.178",
    );
  });

  it("falls back to the shared bucket when the header is shorter than the declared hops", () => {
    // Fewer entries than there are trusted proxies means the header is not what
    // the configuration says it is. Guessing which entry is real would be worse
    // than throttling together.
    hops("3");
    expect(ipOf({ "x-forwarded-for": "203.0.113.7" })).toBe("unknown");
    expect(ipOf({ "x-forwarded-for": "203.0.113.7, 70.41.3.18" })).toBe("unknown");
  });

  it("falls back to the shared bucket when the header is absent or empty", () => {
    hops("1");
    expect(ipOf({})).toBe("unknown");
    expect(ipOf({ "x-forwarded-for": "" })).toBe("unknown");
    expect(ipOf({ "x-forwarded-for": " , " })).toBe("unknown");
  });

  it("treats an unreadable setting as no trust rather than as some trust", () => {
    for (const value of ["banana", "-1", "1.5", ""]) {
      hops(value);
      expect(ipOf({ "x-forwarded-for": "203.0.113.7" }), value).toBe("unknown");
    }
  });
});

describe("the windows map does not grow without bound", () => {
  it("stays under its cap however many distinct keys arrive", () => {
    resetRateLimits();
    const rule = { limit: 10, windowMs: 60_000 };
    const t = 5_000_000;

    // Token buckets are keyed by the token presented, which is caller-supplied
    // and unbounded. Between sweeps — up to a minute — every guess used to add
    // a permanent entry.
    for (let i = 0; i < 20_000; i += 1) {
      rateLimit(`token:guess-${i}`, rule, t);
    }

    expect(windowCount()).toBeLessThanOrEqual(10_000);
  });

  it("still enforces the limit for a key it is actively counting", () => {
    resetRateLimits();
    const rule = { limit: 3, windowMs: 60_000 };
    const t = 6_000_000;

    for (let i = 0; i < 3; i += 1) {
      expect(rateLimit("token:real", rule, t).allowed).toBe(true);
    }
    expect(rateLimit("token:real", rule, t).allowed).toBe(false);

    // Flooding distinct keys must not evict the bucket that is at its limit
    // ahead of the ones that are not: eviction takes the soonest to expire.
    for (let i = 0; i < 15_000; i += 1) {
      rateLimit(`token:flood-${i}`, rule, t + 1000);
    }
    expect(rateLimit("token:real", rule, t + 2000).allowed).toBe(false);
  });
});

describe("the in-process limiter is not deployable by accident", () => {
  // `NODE_ENV` is a non-writable property on process.env under Vitest, so it is
  // stubbed rather than assigned.
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const setEnv = (value: string) => vi.stubEnv("NODE_ENV", value);

  it("warns at startup in production when no shared store is configured", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setEnv("production");
    vi.stubEnv("RATE_LIMIT_STORE", "");

    warnIfRateLimiterIsNotShared();

    expect(warn).toHaveBeenCalledOnce();
    const message = warn.mock.calls[0].join(" ");
    // The warning has to say what is actually wrong, not just that something is.
    expect(message).toMatch(/per-process|in-memory|in process/i);
    expect(message).toMatch(/RATE_LIMIT_STORE/);
  });

  it("stays quiet once an operator has acknowledged the limitation", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setEnv("production");
    vi.stubEnv("RATE_LIMIT_STORE", "memory");

    warnIfRateLimiterIsNotShared();

    expect(warn).not.toHaveBeenCalled();
  });

  it("says nothing in development or test", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubEnv("RATE_LIMIT_STORE", "");

    for (const value of ["development", "test"]) {
      setEnv(value);
      warnIfRateLimiterIsNotShared();
    }

    expect(warn).not.toHaveBeenCalled();
  });
});
