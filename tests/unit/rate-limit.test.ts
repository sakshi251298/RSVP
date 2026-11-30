import { describe, it, expect } from "vitest";
import {
  rateLimit,
  resetRateLimits,
  clientIp,
  PUBLIC_WRITE_LIMITS,
} from "@/lib/rate-limit";

/**
 * The parts of the limiter an HTTP test cannot reach without waiting a minute:
 * what happens at the edge of a window, and how a caller's address is decided.
 * `now` is an argument for exactly this reason.
 */
const rule = { limit: 3, windowMs: 60_000 };

describe("the window", () => {
  it("allows the allowance and refuses the next request", () => {
    resetRateLimits();
    const t = 1_000_000;

    expect(rateLimit("k", rule, t).allowed).toBe(true);
    expect(rateLimit("k", rule, t + 1).allowed).toBe(true);
    expect(rateLimit("k", rule, t + 2).allowed).toBe(true);

    const refused = rateLimit("k", rule, t + 3);
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBe(60);
  });

  it("opens again once the window has passed, and not a moment before", () => {
    resetRateLimits();
    const t = 2_000_000;
    for (let i = 0; i < rule.limit; i += 1) rateLimit("k", rule, t);

    expect(rateLimit("k", rule, t + rule.windowMs - 1).allowed).toBe(false);
    expect(rateLimit("k", rule, t + rule.windowMs).allowed).toBe(true);
  });

  it("counts each key separately", () => {
    resetRateLimits();
    const t = 3_000_000;
    for (let i = 0; i < rule.limit; i += 1) rateLimit("a", rule, t);

    expect(rateLimit("a", rule, t).allowed).toBe(false);
    expect(rateLimit("b", rule, t).allowed).toBe(true);
  });

  it("refusals do not extend the window", () => {
    resetRateLimits();
    const t = 4_000_000;
    for (let i = 0; i < rule.limit; i += 1) rateLimit("k", rule, t);

    // Hammering throughout the window moves nothing.
    for (let i = 1; i < 50; i += 1) rateLimit("k", rule, t + i * 1000);
    expect(rateLimit("k", rule, t + rule.windowMs).allowed).toBe(true);
  });

});

describe("the caller's address", () => {
  const ipOf = (headers: Record<string, string>) =>
    clientIp(new Request("http://localhost/x", { headers }));

  /**
   * This suite runs with TRUSTED_PROXY_HOPS=1 (see tests/setup.ts), so the
   * rightmost entry is the one a trusted proxy appended.
   *
   * This case used to read the *first* entry, under the heading "the original
   * client, not the last proxy hop". That entry is the client's own input: a
   * caller rotating the header got a fresh bucket per request, so the per-IP
   * limit never tripped. tests/unit/trusted-proxy.test.ts covers the setting in
   * full.
   */
  it("is the entry the trusted proxy appended, not the one the client chose", () => {
    expect(ipOf({ "x-forwarded-for": "203.0.113.7, 70.41.3.18, 150.172.238.178" }))
      .toBe("150.172.238.178");
  });

  it("falls back to one shared bucket when there is no address at all", () => {
    // Unidentifiable callers share a bucket: throttled together rather than
    // exempt.
    expect(ipOf({})).toBe("unknown");
  });
});

describe("the public write limits", () => {
  it("are generous for a household and tight for a guesser", () => {
    // A household correcting its answer a few times must never see a refusal;
    // a caller doing hundreds a minute must.
    expect(PUBLIC_WRITE_LIMITS.perToken.limit).toBeGreaterThanOrEqual(5);
    expect(PUBLIC_WRITE_LIMITS.perToken.limit).toBeLessThan(60);
    expect(PUBLIC_WRITE_LIMITS.perIp.limit).toBeGreaterThan(
      PUBLIC_WRITE_LIMITS.perToken.limit,
    );
  });
});
