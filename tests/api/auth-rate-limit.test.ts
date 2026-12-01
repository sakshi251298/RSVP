import { describe, it, expect } from "vitest";
import { POST as SIGN_UP } from "@/app/api/v1/auth/signup/route";
import { POST as SIGN_IN } from "@/app/api/v1/auth/signin/route";
import { SIGN_IN_LIMITS, checkSignIn } from "@/auth/signin-limit";
import { buildRequest, callRoute } from "../helpers/call";

/**
 * Repeated sign-in failures are throttled.
 *
 * The limiter itself is `lib/rate-limit`, already built and already tested;
 * what is tested here is the policy this ticket adds on top of it — which
 * buckets a sign-in counts against, and that filling one does not fill the
 * other. The rules are read from `SIGN_IN_LIMITS` rather than retyped, so
 * raising a limit does not mean editing a magic number in two places.
 */
const PASSWORD = "a-perfectly-ordinary-password";
const WRONG = "not-the-right-password";

async function account(email: string, ip: string) {
  const response = await callRoute(SIGN_UP, {
    url: "/api/v1/auth/signup",
    method: "POST",
    json: { email, password: PASSWORD },
    ip,
  });
  expect(response.status).toBe(201);
}

/** A bare request carrying just an address, for the limiter's own seam. */
const fromIp = (ip: string) => buildRequest({ ip });

const attempt = (email: string, password: string, ip: string) =>
  callRoute(SIGN_IN, {
    url: "/api/v1/auth/signin",
    method: "POST",
    json: { email, password },
    ip,
  });

describe("sign-in rate limiting", () => {
  it("stops answering one account after enough wrong passwords", async () => {
    const email = "brute@example.test";
    await account(email, "192.0.2.1");

    const statuses: number[] = [];
    for (let i = 0; i < SIGN_IN_LIMITS.perEmail.limit + 2; i += 1) {
      // A different address each time: this is the distributed attack, which
      // only the per-email bucket can see.
      const response = await attempt(email, WRONG, `192.0.2.${10 + i}`);
      statuses.push(response.status);
    }

    expect(statuses.filter((s) => s === 401)).toHaveLength(
      SIGN_IN_LIMITS.perEmail.limit,
    );
    expect(statuses.slice(SIGN_IN_LIMITS.perEmail.limit)).toEqual([429, 429]);
  });

  it("keeps refusing even when the password becomes correct", async () => {
    // Otherwise the limit is a speed bump an attacker drives through on the
    // one guess that matters.
    const email = "exhausted@example.test";
    await account(email, "192.0.2.2");

    for (let i = 0; i < SIGN_IN_LIMITS.perEmail.limit; i += 1) {
      await attempt(email, WRONG, `192.0.2.${100 + i}`);
    }

    const response = await attempt(email, PASSWORD, "192.0.2.200");
    expect(response.status).toBe(429);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(response.headers.get("retry-after")).toBeTruthy();
  });

  it("counts a capitalised email against the same bucket", async () => {
    const email = "shiftkey@example.test";
    await account(email, "192.0.2.3");

    for (let i = 0; i < SIGN_IN_LIMITS.perEmail.limit; i += 1) {
      // Alternating the capitalisation: if the bucket key is the raw string,
      // each spelling gets its own allowance and the limit does nothing.
      const spelled = i % 2 ? email.toUpperCase() : email;
      await attempt(spelled, WRONG, `192.0.2.${150 + i}`);
    }

    expect((await attempt(email, PASSWORD, "192.0.2.210")).status).toBe(429);
  });

  it("stops one address spraying a password across many accounts", async () => {
    // Every attempt is on a different, non-existent account, so the per-email
    // bucket never sees two of anything. Only the per-IP bucket can stop this.
    const attacker = "203.0.113.200";

    const statuses: number[] = [];
    for (let i = 0; i < SIGN_IN_LIMITS.perIp.limit + 2; i += 1) {
      const response = await attempt(`victim-${i}@example.test`, WRONG, attacker);
      statuses.push(response.status);
    }

    expect(statuses.filter((s) => s === 429)).toHaveLength(2);
    expect(statuses.at(-1)).toBe(429);
  });

  /**
   * The per-email bucket is an account lockout. A flood that knows someone's
   * address can spend that person's allowance and leave them refused until the
   * window rolls — and nothing keyed on the email can avoid it. The reasoning
   * for accepting it, and why the two alternatives are worse, is in
   * `auth/signin-limit`.
   *
   * These two cases pin the properties that make it survivable, because those
   * are the ones a future change could quietly take away.
   */
  it("does not let a flood's excess deepen the lockout it causes", async () => {
    // The ordering that matters: the address is checked first, and an attempt
    // refused on the address does not count against the email. So a host
    // flooding one person's address burns that person's ten and then only its
    // own allowance — it cannot keep stacking attempts onto the victim.
    const email = "victim@example.test";
    const flood = "203.0.113.250";
    const now = Date.now();

    let emailAttemptsCharged = 0;
    for (let i = 0; i < SIGN_IN_LIMITS.perIp.limit + 50; i += 1) {
      // An attempt that got past the address check is one that was charged to
      // the email; one refused on the address never reached that bucket.
      const allowed = await checkSignIn(fromIp(flood), email, now);
      if (allowed.ok) emailAttemptsCharged += 1;
    }

    // Exactly the email allowance was spendable, not the flood's whole volume.
    expect(emailAttemptsCharged).toBe(SIGN_IN_LIMITS.perEmail.limit);
  });

  it("heals on its own when the window rolls", async () => {
    // The lockout has to be temporary without anyone intervening: there is no
    // unlock button in this app, and a person locked out by someone else's
    // malice must simply be able to wait.
    const email = "heals@example.test";
    const ip = "203.0.113.251";
    const now = Date.now();

    for (let i = 0; i < SIGN_IN_LIMITS.perEmail.limit; i += 1) {
      expect((await checkSignIn(fromIp(ip), email, now)).ok).toBe(true);
    }
    const refused = await checkSignIn(fromIp(ip), email, now);
    expect(refused.ok).toBe(false);
    expect(refused.ok === false && refused.retryAfterSeconds).toBeGreaterThan(0);

    // One window later, from the same address, the person is let back in.
    const later = now + SIGN_IN_LIMITS.perEmail.windowMs + 1_000;
    expect((await checkSignIn(fromIp(ip), email, later)).ok).toBe(true);

    // And the window is short enough to wait out rather than a day-long ban.
    expect(SIGN_IN_LIMITS.perEmail.windowMs).toBeLessThanOrEqual(30 * 60_000);
  });

  it("says nothing about whether the account exists when it refuses", async () => {
    const real = "limited-real@example.test";
    await account(real, "192.0.2.5");

    const exhaust = async (email: string, ip: string) => {
      for (let i = 0; i < SIGN_IN_LIMITS.perEmail.limit + 1; i += 1) {
        await attempt(email, WRONG, ip);
      }
      return attempt(email, WRONG, ip);
    };

    const onReal = await exhaust(real, "198.51.100.10");
    const onFiction = await exhaust("limited-fake@example.test", "198.51.100.11");

    expect(onReal.status).toBe(429);
    expect(onFiction.status).toBe(429);

    // Everything in the refusal must match, except the countdown. The two
    // windows opened at different moments, so `retryAfterSeconds` legitimately
    // differs by a second or so — and comparing the raw bodies made this test
    // fail whenever the two requests straddled a second boundary. That number
    // says when the window closes, never whether the account exists, so it is
    // normalised here and checked separately rather than compared.
    const withoutCountdown = async (response: Response) => {
      const body = JSON.parse(await response.text());
      expect(body.error.retryAfterSeconds).toBeGreaterThan(0);
      body.error.retryAfterSeconds = "<countdown>";
      return JSON.stringify(body);
    };

    expect(await withoutCountdown(onReal)).toBe(await withoutCountdown(onFiction));
  });
});
