/**
 * A fixed-window rate limiter, in memory, deliberately small.
 *
 * It guards the two endpoints that take no account and no session: submitting
 * a household's answer and changing it. Those are reachable by anyone holding
 * a link — and by anyone trying links — so they are where abuse lands.
 *
 * Two buckets, checked independently:
 *
 *   - **per token**, so one link cannot be hammered however many connections
 *     the caller has; and
 *   - **per IP**, so one connection cannot walk the token space however many
 *     different tokens it presents.
 *
 * One alone would not do. A per-token limit cannot see a guesser, because every
 * guess is a new token; a per-IP limit cannot see a botnet pounding one stolen
 * link.
 *
 * In-memory means per-process, which is honest about what it is: it holds on
 * one server and is a speed bump behind several. The real answer for a fleet is
 * a shared store or the edge, and the seam for that is this file — `rateLimit`
 * is the only thing the routes call. It is not a substitute for the token being
 * unguessable in the first place (32 bytes of HMAC output), which is what
 * actually makes guessing hopeless; this makes it expensive as well.
 *
 * Because "per-process" is a property nobody can see from the outside until it
 * matters, `warnIfRateLimiterIsNotShared` says so at startup in production
 * rather than leaving it to be found behind a load balancer. The other thing a
 * deployment has to declare is how many proxies are in front of it —
 * TRUSTED_PROXY_HOPS, see `clientIp`.
 */

export interface RateLimitRule {
  /** Requests allowed inside one window. */
  limit: number;
  windowMs: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  /** Whole seconds until the current window ends; 0 when allowed. */
  retryAfterSeconds: number;
}

/**
 * The limits the public write endpoints run with.
 *
 * Ten answers a minute from one link is far above anything a household does —
 * a person correcting their party size twice is nowhere near it — and far
 * below a useful attack rate. Thirty a minute from one address covers a family
 * behind one NAT answering together.
 */
export const PUBLIC_WRITE_LIMITS = {
  perToken: { limit: 10, windowMs: 60_000 } satisfies RateLimitRule,
  perIp: { limit: 30, windowMs: 60_000 } satisfies RateLimitRule,
};

interface Window {
  count: number;
  /** When this window ends, in epoch ms. */
  expiresAt: number;
}

const windows = new Map<string, Window>();

/**
 * Count one request against `key` and say whether it may proceed.
 *
 * `now` is a parameter so the window's edges are testable as arguments rather
 * than by waiting a minute. A refused request still does not extend the window:
 * a fixed window, not a penalty box.
 */
export function rateLimit(
  key: string,
  rule: RateLimitRule,
  now: number = Date.now(),
): RateLimitDecision {
  const existing = windows.get(key);

  if (!existing || existing.expiresAt <= now) {
    windows.set(key, { count: 1, expiresAt: now + rule.windowMs });
    sweep(now);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (existing.count >= rule.limit) {
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((existing.expiresAt - now) / 1000)),
    };
  }

  existing.count += 1;
  return { allowed: true, retryAfterSeconds: 0 };
}

/**
 * The most windows held at once.
 *
 * Generous next to any honest load — tens of thousands of distinct tokens and
 * addresses inside one minute — and small enough that the map cannot be grown
 * into a memory problem.
 */
const MAX_WINDOWS = 10_000;

/**
 * Drop expired windows so a long-running process does not grow without bound.
 * Done on window creation rather than on a timer: no interval to leak, and the
 * cost is paid by whoever is making the traffic.
 *
 * The 60-second throttle on sweeping is what made this unbounded in practice.
 * Token buckets are keyed by the token presented, which is caller-supplied and
 * unbounded, so between two sweeps a guesser added one permanent entry per
 * guess — a minute of that at any real request rate is a lot of map. The
 * throttle is therefore bypassed whenever the map is over its cap.
 *
 * If dropping expired windows is not enough, entries are evicted **lowest
 * count first**, tie-broken by soonest expiry. That ordering is the point: a
 * flood presents a new key per request, so its own entries all sit at count 1
 * and are the first things thrown away, while a bucket at its limit — the one
 * actually throttling somebody — is the last. Evicting by expiry alone would
 * invert that, because a flood's entries are the *newest* and so the longest
 * lived, and a caller could clear the bucket that was throttling them by
 * flooding harder. That is a rate limiter you can switch off.
 *
 * Eviction goes down to a low-water mark rather than exactly to the cap, so the
 * sort is paid once per few thousand inserts instead of on every request once
 * the map is full.
 */
const EVICT_TO = Math.floor(MAX_WINDOWS * 0.9);

let lastSweep = 0;
function sweep(now: number): void {
  const overCap = windows.size > MAX_WINDOWS;
  if (!overCap && now - lastSweep < 60_000) return;
  lastSweep = now;

  for (const [key, window] of windows) {
    if (window.expiresAt <= now) windows.delete(key);
  }

  if (windows.size <= MAX_WINDOWS) return;

  const ordered = [...windows].sort(
    (a, b) => a[1].count - b[1].count || a[1].expiresAt - b[1].expiresAt,
  );
  for (const [key] of ordered.slice(0, windows.size - EVICT_TO)) {
    windows.delete(key);
  }
}

/** Test seam: how many windows are held right now. */
export function windowCount(): number {
  return windows.size;
}

/** Test seam: the counters are process-global, so each test starts clean. */
export function resetRateLimits(): void {
  windows.clear();
  lastSweep = 0;
}

/**
 * Say out loud, at startup, that these counters are per-process.
 *
 * This is not a fix and is not pretending to be one. The counters live in one
 * process's memory, so behind N instances the effective limit is N times what
 * this file says, and a round-robin load balancer is enough to make the per-IP
 * bucket substantially useless. Building a shared store is a different piece of
 * work and deliberately not done here.
 *
 * What is wrong with leaving it undocumented is that nothing about a deployment
 * reveals it: the limiter looks like it is working, every instance refuses the
 * 31st request it personally saw, and the only symptom is abuse that never quite
 * gets throttled. So production says it at boot.
 *
 * `RATE_LIMIT_STORE=memory` silences it. That is an operator writing down that
 * they know — one instance, or an edge limiter doing the real work in front —
 * rather than a setting that changes any behaviour here. It exists so the
 * warning can be acknowledged instead of learned to be ignored, which is how a
 * startup warning stops being read.
 */
export function warnIfRateLimiterIsNotShared(): void {
  if (process.env.NODE_ENV !== "production") return;
  if (process.env.RATE_LIMIT_STORE) return;

  console.warn(
    "[rate-limit] Rate limiting is in-memory and therefore per-process. " +
      "Behind more than one instance the effective limit is multiplied by the " +
      "instance count, and the per-IP bucket stops being meaningful under a " +
      "load balancer. Run one instance, or enforce these limits at the edge. " +
      "Set RATE_LIMIT_STORE=memory to acknowledge this and silence the warning.",
  );
}

/** The bucket every caller whose address cannot be established shares. */
const SHARED_BUCKET = "unknown";

/**
 * How many proxies are in front of this process, per TRUSTED_PROXY_HOPS.
 *
 * Read on each call rather than cached: the cost is one small parse on a path
 * that already does a database lookup and an HMAC, and it keeps the setting
 * honest under a test harness or a reload that changes the environment after
 * modules have loaded.
 *
 * Anything that is not a non-negative integer — a typo, a stray unit, an empty
 * value — reads as 0. An unreadable setting must mean *no* trust, never some:
 * the failure mode of guessing is that the limiter silently stops working,
 * which is the bug this replaced.
 */
function trustedProxyHops(): number {
  const raw = process.env.TRUSTED_PROXY_HOPS?.trim();
  if (!raw) return 0;
  if (!/^\d+$/.test(raw)) return 0;
  return Number.parseInt(raw, 10);
}

/**
 * The caller's address as far as this process can *justify*.
 *
 * `x-forwarded-for` is a header: it is written by whoever is calling, and is
 * worth something only when a proxy you control appended the entry you read.
 * Taking the first entry unconditionally — which is what this did — handed the
 * caller the key to their own bucket. A client sending a fresh
 * `x-forwarded-for` per request got a fresh bucket per request, so the per-IP
 * limit never tripped. That is not a small loss: the per-token bucket cannot
 * see a guesser at all, because every guess is a new token, so the IP bucket
 * was the entire defence against walking the token space.
 *
 * So trust is declared, not inferred:
 *
 *   - **0 hops (the default)** — in front of no proxy the header is pure client
 *     input. It is ignored completely, and every caller shares one bucket. That
 *     is deliberately blunt: a single shared bucket throttles honest traffic
 *     together, which is the safe direction to be wrong in, and the per-token
 *     bucket still does its own work. `x-real-ip` is ignored for the same
 *     reason — it is just as forgeable.
 *   - **N hops** — the Nth entry from the right. With client → p1 → app and one
 *     trusted hop, p1 appended the client's address and it is rightmost. Add a
 *     proxy in front and the client's address moves one to the left, which is
 *     exactly what N counts. Entries to the left of it are whatever the client
 *     chose to send and are never read.
 *
 * A header with fewer entries than the declared hops is not what the
 * configuration says it is, so it falls back to the shared bucket rather than
 * picking whichever entry happens to be there: a misconfiguration should
 * over-throttle, not stop limiting.
 */
export function clientIp(request: Request): string {
  const hops = trustedProxyHops();
  if (hops === 0) return SHARED_BUCKET;

  const forwarded = request.headers.get("x-forwarded-for");
  if (!forwarded) return SHARED_BUCKET;

  const entries = forwarded
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length < hops) return SHARED_BUCKET;

  return entries[entries.length - hops] || SHARED_BUCKET;
}

export type PublicWriteCheck =
  | { ok: true }
  | { ok: false; retryAfterSeconds: number };

/**
 * The check both public write endpoints make, in one place so they cannot
 * drift apart.
 *
 * The address is checked first, and a request refused on the address does not
 * count against the token: otherwise one flooding IP could lock a household
 * out of its own answer — denial of service by proxy.
 */
export function checkPublicWrite(
  request: Request,
  token: string,
  now: number = Date.now(),
): PublicWriteCheck {
  const byIp = rateLimit(`ip:${clientIp(request)}`, PUBLIC_WRITE_LIMITS.perIp, now);
  if (!byIp.allowed) {
    return { ok: false, retryAfterSeconds: byIp.retryAfterSeconds };
  }

  const byToken = rateLimit(
    `token:${token}`,
    PUBLIC_WRITE_LIMITS.perToken,
    now,
  );
  if (!byToken.allowed) {
    return { ok: false, retryAfterSeconds: byToken.retryAfterSeconds };
  }

  return { ok: true };
}

/**
 * The refusal. It says only that there were too many requests and when to try
 * again — never which bucket ran out, nor anything about the link presented.
 * Telling a guesser which of their inputs was interesting is free information.
 */
export function rateLimited(retryAfterSeconds: number): Response {
  return Response.json(
    {
      error: {
        code: "RATE_LIMITED",
        message: "Too many requests. Please wait a moment and try again.",
        retryAfterSeconds,
      },
    },
    { status: 429, headers: { "retry-after": String(retryAfterSeconds) } },
  );
}
