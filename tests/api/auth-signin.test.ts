import { describe, it, expect } from "vitest";
import { and, eq, isNull } from "drizzle-orm";
import { POST as SIGN_UP } from "@/app/api/v1/auth/signup/route";
import { POST as SIGN_IN } from "@/app/api/v1/auth/signin/route";
import { POST as SIGN_OUT } from "@/app/api/v1/auth/signout/route";
import { GET as ME } from "@/app/api/v1/me/route";
import { SESSION_COOKIE, SESSION_MAX_AGE_SECONDS } from "@/auth/session-cookie";
import { getDb } from "@/db/client";
import { sessions, users } from "@/db/schema";
import { hashToken } from "@/lib/tokens";
import { callRoute, callJson } from "../helpers/call";
import { createUser } from "../helpers/factories";

const PASSWORD = "a-perfectly-ordinary-password";
const WRONG = "a-perfectly-ordinary-passwerd";

let ipCounter = 0;
/** A fresh address per attempt, so one case's traffic never throttles another's. */
const freshIp = () => `198.18.${Math.floor(ipCounter / 250) % 250}.${(ipCounter += 1) % 250}`;

async function account(email: string) {
  const { status } = await callJson(SIGN_UP, {
    url: "/api/v1/auth/signup",
    method: "POST",
    json: { email, password: PASSWORD },
    ip: freshIp(),
  });
  expect(status).toBe(201);
  return email;
}

function attempt(email: string, password: string, ip = freshIp()) {
  return callRoute(SIGN_IN, {
    url: "/api/v1/auth/signin",
    method: "POST",
    json: { email, password },
    ip,
  });
}

function tokenFromCookie(response: Response): string {
  const cookie = response.headers.get("set-cookie");
  expect(cookie).toBeTruthy();
  const match = /rsvp_session=([^;]+)/.exec(cookie!);
  expect(match).toBeTruthy();
  return decodeURIComponent(match![1]);
}

/** Everything a caller can observe about a response, for comparing two of them. */
async function observable(response: Response) {
  return {
    status: response.status,
    body: await response.text(),
    headers: [...response.headers.entries()]
      .map(([k, v]) => `${k}: ${v}`)
      .sort(),
  };
}

describe("signing in", () => {
  it("accepts the right password and hands over a working session", async () => {
    const email = await account("priya@example.test");

    const response = await attempt(email, PASSWORD);
    expect(response.status).toBe(204);

    const cookie = response.headers.get("set-cookie");
    expect(cookie?.toLowerCase()).toContain("httponly");
    expect(cookie?.toLowerCase()).toContain("samesite=lax");
    expect(cookie?.toLowerCase()).toContain("path=/");

    const me = await callJson(ME, {
      url: "/api/v1/me",
      token: tokenFromCookie(response),
    });
    expect(me.status).toBe(200);
    expect(me.body.email).toBe(email);
  });

  it("does not care how the email was capitalised or spaced", async () => {
    const email = await account("kwame@example.test");

    const response = await attempt("  KWAME@Example.TEST  ", PASSWORD);
    expect(response.status).toBe(204);
  });

  it("gives the session the same lifetime as the cookie", async () => {
    const email = await account("lifetime@example.test");
    const before = Date.now();

    const response = await attempt(email, PASSWORD);
    const token = tokenFromCookie(response);

    const [row] = await getDb()
      .select()
      .from(sessions)
      .where(eq(sessions.tokenHash, hashToken(token)));

    // A cookie the browser keeps sending after the server stopped honouring
    // it, or the reverse, is a confusing bug to be on the wrong end of.
    expect(response.headers.get("set-cookie")).toContain(
      `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
    );
    const expected = before + SESSION_MAX_AGE_SECONDS * 1000;
    expect(row.expiresAt!.getTime()).toBeGreaterThanOrEqual(expected - 5_000);
    expect(row.expiresAt!.getTime()).toBeLessThanOrEqual(expected + 60_000);
    expect(row.revokedAt).toBeNull();
  });

  it("refuses the wrong password and sets no cookie", async () => {
    const email = await account("wrong@example.test");

    const response = await attempt(email, WRONG);
    expect(response.status).toBe(401);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("never echoes the password back", async () => {
    const email = await account("echo@example.test");

    for (const password of [PASSWORD, WRONG, "", "short"]) {
      const response = await attempt(email, password);
      const text = await response.text();
      if (password) expect(text).not.toContain(password);
    }
  });
});

/**
 * The account-discovery oracle, which is the point of this part of the ticket.
 *
 * A sign-in form that answers differently for "no such account" and "wrong
 * password" lets anyone type an address and learn whether that person has an
 * account here. On an app whose whole subject is who was invited to whose
 * wedding, that is not a theoretical privacy problem.
 *
 * Closing it is not "use the same message". It is that nothing a caller can
 * observe differs — status, body, every header, and roughly the time taken.
 */
describe("a failed sign-in", () => {
  it("is indistinguishable between an unknown email and a wrong password", async () => {
    const known = await account("known@example.test");

    const wrongPassword = await observable(await attempt(known, WRONG));
    const unknownEmail = await observable(
      await attempt("nobody-at-all@example.test", WRONG),
    );
    // A third shape: an address that is not registered and a password that is
    // not even well-formed.
    const unknownAndShort = await observable(
      await attempt("also-nobody@example.test", "x"),
    );
    // And an account that exists but has no password at all — every factory
    // user and every demo-seed row is one of these. This is the case that
    // tempts an implementation into a third answer.
    const passwordless = await createUser();
    const noPassword = await observable(
      await attempt(passwordless.email, WRONG),
    );

    for (const other of [unknownEmail, unknownAndShort, noPassword]) {
      expect(other.status).toBe(wrongPassword.status);
      expect(other.body).toBe(wrongPassword.body);
      expect(other.headers).toEqual(wrongPassword.headers);
    }

    // Sanity: the comparison above would also pass if sign-in refused
    // everybody, so prove the right password still works.
    expect((await attempt(known, PASSWORD)).status).toBe(204);
  });

  it("says nothing about accounts in the body it does return", async () => {
    const response = await attempt("nobody-here@example.test", WRONG);
    const body = (await response.json()) as { error: { message: string } };

    const message = body.error.message.toLowerCase();
    // The wording must not pick a side. "No account with that email", "that
    // user does not exist", "incorrect password for this account" all do.
    for (const tell of [
      "no account",
      "not found",
      "does not exist",
      "unknown email",
      "no such",
      "unregistered",
      "incorrect password",
      "wrong password",
      "sign up",
    ]) {
      expect(message).not.toContain(tell);
    }
  });

  it("takes comparable time whether or not the account exists", async () => {
    // The bodies can be identical and the form still be an oracle by
    // stopwatch: a missing account that returns before hashing anything
    // answers in a millisecond where a real one spends Argon2id's tens.
    const known = await account("timed@example.test");

    const time = async (email: string) => {
      const runs: number[] = [];
      for (let i = 0; i < 3; i += 1) {
        const started = performance.now();
        await attempt(email, WRONG);
        runs.push(performance.now() - started);
      }
      return runs.sort((a, b) => a - b)[1];
    };

    const real = await time(known);
    const absent = await time("never-registered@example.test");

    // A wide band on purpose: this runs on whatever machine happens to be
    // free, and the assertion that matters is the order of magnitude. An
    // early return on a missing user shows up here as a ratio of 50 or more.
    expect(absent).toBeGreaterThan(real * 0.3);
    expect(absent).toBeLessThan(real * 4);
  });
});

describe("signing out", () => {
  it("clears the cookie and revokes the session row", async () => {
    const email = await account("goodbye@example.test");
    const token = tokenFromCookie(await attempt(email, PASSWORD));

    const response = await callRoute(SIGN_OUT, {
      url: "/api/v1/auth/signout",
      method: "POST",
      token,
    });
    expect(response.status).toBe(204);

    const cookie = response.headers.get("set-cookie");
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    expect(cookie).toContain("Max-Age=0");

    // Clearing the cookie alone would leave a live session behind, which is
    // what a person pressing "sign out" on a shared machine is trying to
    // prevent. The row has to be dead too.
    const [row] = await getDb()
      .select()
      .from(sessions)
      .where(eq(sessions.tokenHash, hashToken(token)));
    expect(row.revokedAt).not.toBeNull();

    // And the token is refused by the ordinary lookup, not merely marked.
    const me = await callJson(ME, { url: "/api/v1/me", token });
    expect(me.status).toBe(401);
  });

  it("works from the cookie, which is all a browser form can send", async () => {
    const email = await account("cookie-out@example.test");
    const token = tokenFromCookie(await attempt(email, PASSWORD));

    const response = await callRoute(SIGN_OUT, {
      url: "/api/v1/auth/signout",
      method: "POST",
      headers: { cookie: `${SESSION_COOKIE}=${encodeURIComponent(token)}` },
    });
    expect(response.status).toBe(204);

    expect(
      (await callJson(ME, { url: "/api/v1/me", token })).status,
    ).toBe(401);
  });

  it("ends only this session, not the person's other ones", async () => {
    const email = await account("two-devices@example.test");
    const laptop = tokenFromCookie(await attempt(email, PASSWORD));
    const phone = tokenFromCookie(await attempt(email, PASSWORD));

    await callRoute(SIGN_OUT, {
      url: "/api/v1/auth/signout",
      method: "POST",
      token: laptop,
    });

    expect((await callJson(ME, { url: "/api/v1/me", token: laptop })).status).toBe(401);
    expect((await callJson(ME, { url: "/api/v1/me", token: phone })).status).toBe(200);
  });

  it("answers the same way when it is given nothing to sign out of", async () => {
    // A 401 here would make sign-out a liveness oracle for tokens, and it
    // would also mean a person whose session already expired gets an error
    // page for pressing "sign out" — the one action that cannot fail.
    const nothing = await callRoute(SIGN_OUT, {
      url: "/api/v1/auth/signout",
      method: "POST",
    });
    expect(nothing.status).toBe(204);

    const bogus = await callRoute(SIGN_OUT, {
      url: "/api/v1/auth/signout",
      method: "POST",
      token: "not-a-real-token-at-all",
    });
    expect(bogus.status).toBe(204);
    expect(bogus.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("leaves the first revocation time alone when pressed twice", async () => {
    const email = await account("twice@example.test");
    const token = tokenFromCookie(await attempt(email, PASSWORD));

    await callRoute(SIGN_OUT, { url: "/api/v1/auth/signout", method: "POST", token });
    const [first] = await getDb()
      .select()
      .from(sessions)
      .where(eq(sessions.tokenHash, hashToken(token)));

    await callRoute(SIGN_OUT, { url: "/api/v1/auth/signout", method: "POST", token });
    const [second] = await getDb()
      .select()
      .from(sessions)
      .where(eq(sessions.tokenHash, hashToken(token)));

    expect(second.revokedAt!.getTime()).toBe(first.revokedAt!.getTime());
  });
});

describe("sign-in as a browser form post", () => {
  const form = (body: Record<string, string>, ip = freshIp()) =>
    callRoute(SIGN_IN, {
      url: "/api/v1/auth/signin",
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(body).toString(),
      ip,
    });

  it("redirects to the requested page with the cookie set", async () => {
    const email = await account("form@example.test");

    const response = await form({
      email,
      password: PASSWORD,
      next: "/host/events/abc/dashboard",
    });

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/host/events/abc/dashboard");
    expect(response.headers.get("set-cookie")?.toLowerCase()).toContain("httponly");
  });

  it("refuses to be turned into an open redirect", async () => {
    const email = await account("redirect@example.test");

    for (const next of [
      "//evil.test",
      "/\\evil.test",
      "\\\\evil.test",
      "https://evil.test/",
      "http://localhost:3000/host",
      "javascript:alert(1)",
    ]) {
      const response = await form({ email, password: PASSWORD, next });
      expect(response.status).toBe(303);
      // A phishing link that really does sign the victim in is the most
      // effective kind, so anything not plainly a path on this site becomes
      // the default landing page.
      expect(response.headers.get("location")).toBe("/");
    }
  });

  it("sends a failure back to the form without the credentials in the URL", async () => {
    const email = await account("formfail@example.test");

    const response = await form({ email, password: WRONG, next: "/host" });

    expect(response.status).toBe(303);
    const location = response.headers.get("location")!;
    expect(location.startsWith("/signin?")).toBe(true);
    // A redirect URL lands in browser history and the access log.
    expect(location).not.toContain(WRONG);
    expect(location).not.toContain(email);
    expect(location).not.toContain("@");
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("sends the same failure for an unknown email as for a wrong password", async () => {
    const email = await account("formoracle@example.test");

    const wrongPassword = await form({ email, password: WRONG, next: "/host" });
    const unknownEmail = await form({
      email: "no-such-person@example.test",
      password: WRONG,
      next: "/host",
    });

    expect(await observable(unknownEmail)).toEqual(await observable(wrongPassword));
  });
});
