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
 * Drop expired windows so a long-running process holding one entry per IP does
 * not grow without bound. Done on window creation rather than on a timer: no
 * interval to leak, and the cost is paid by whoever is making the traffic.
 */
let lastSweep = 0;
function sweep(now: number): void {
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  for (const [key, window] of windows) {
    if (window.expiresAt <= now) windows.delete(key);
  }
}

/** Test seam: the counters are process-global, so each test starts clean. */
export function resetRateLimits(): void {
  windows.clear();
  lastSweep = 0;
}

/**
 * The caller's address as far as this process can tell.
 *
 * `x-forwarded-for` is a header, so it is only as trustworthy as the proxy in
 * front — behind a trusted one it is the client, in front of none it is
 * forgeable. That is a deployment property, not something this function can
 * fix; what it does do is take the *first* entry (the original client, not the
 * last hop) and fall back to a single shared bucket when there is no header at
 * all, so an unidentifiable caller is throttled rather than exempt.
 */
export function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  const first = forwarded?.split(",")[0]?.trim();
  if (first) return first;
  return request.headers.get("x-real-ip")?.trim() || "unknown";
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
