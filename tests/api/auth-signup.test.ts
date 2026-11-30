import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { POST as SIGN_UP } from "@/app/api/v1/auth/signup/route";
import { GET as ME } from "@/app/api/v1/me/route";
import { SESSION_COOKIE } from "@/auth/session-cookie";
import { getDb } from "@/db/client";
import { users } from "@/db/schema";
import { callRoute, callJson } from "../helpers/call";

/**
 * Creating an account.
 *
 * The session the new account gets is the one that already existed before this
 * ticket — same table, same cookie, same expiry and revocation. So the test
 * that matters is not "a cookie came back", it is "the cookie works on a real
 * authenticated endpoint", which is the last assertion of the first case.
 */
const PASSWORD = "a-perfectly-ordinary-password";

const signUp = (body: unknown, ip = "203.0.113.10") =>
  callJson(SIGN_UP, {
    url: "/api/v1/auth/signup",
    method: "POST",
    json: body,
    ip,
  });

const cookieOf = (response: Response) => response.headers.get("set-cookie");

/** The session token out of a `set-cookie` header, for use as a bearer token. */
function tokenFromCookie(response: Response): string {
  const cookie = cookieOf(response);
  expect(cookie).toBeTruthy();
  const match = /rsvp_session=([^;]+)/.exec(cookie!);
  expect(match).toBeTruthy();
  return decodeURIComponent(match![1]);
}

describe("signing up", () => {
  it("creates the account and signs the person straight in", async () => {
    const response = await callRoute(SIGN_UP, {
      url: "/api/v1/auth/signup",
      method: "POST",
      json: { email: "nadia@example.test", password: PASSWORD },
      ip: "203.0.113.11",
    });

    expect(response.status).toBe(201);

    const cookie = cookieOf(response);
    expect(cookie?.toLowerCase()).toContain("httponly");
    expect(cookie?.toLowerCase()).toContain("samesite=lax");
    expect(cookie).toContain(`${SESSION_COOKIE}=`);

    // The real proof: the credential the signup handed back is a session this
    // app's ordinary lookup accepts, on an endpoint that knows nothing about
    // signup. A second session concept would fail here.
    const me = await callJson(ME, {
      url: "/api/v1/me",
      token: tokenFromCookie(response),
    });
    expect(me.status).toBe(200);
    expect(me.body.email).toBe("nadia@example.test");
  });

  it("stores an Argon2id hash and never the password", async () => {
    await signUp({ email: "rohan@example.test", password: PASSWORD });

    const [row] = await getDb()
      .select()
      .from(users)
      .where(eq(users.email, "rohan@example.test"));

    expect(row.passwordHash).toBeTruthy();
    expect(row.passwordHash!.startsWith("$argon2id$")).toBe(true);

    // Not the password, and not anything reversible to it. Reading the whole
    // row rather than the one column, so a password smuggled into
    // `display_name` or any future column fails this too.
    expect(JSON.stringify(row)).not.toContain(PASSWORD);
  });

  it("never puts the password in the response", async () => {
    const { body } = await signUp({
      email: "mei@example.test",
      password: PASSWORD,
    });

    expect(JSON.stringify(body)).not.toContain(PASSWORD);
    expect(JSON.stringify(body)).not.toContain("argon2");
    expect(JSON.stringify(body)).not.toContain("passwordHash");
  });

  it("refuses a second account on the same email", async () => {
    const first = await signUp({ email: "taken@example.test", password: PASSWORD });
    expect(first.status).toBe(201);

    const second = await signUp({
      email: "taken@example.test",
      password: "a-completely-different-password",
    });
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe("EMAIL_TAKEN");

    // And the original account is untouched — no session, no rehash.
    const rows = await getDb()
      .select()
      .from(users)
      .where(eq(users.email, "taken@example.test"));
    expect(rows).toHaveLength(1);
  });

  it("treats the email case-insensitively, so one person gets one account", async () => {
    const first = await signUp({ email: "Aisha@Example.Test", password: PASSWORD });
    expect(first.status).toBe(201);

    // Nobody remembers how they capitalised their email. Two accounts here
    // would mean a person locked out of their own families by a shift key.
    const second = await signUp({ email: "aisha@example.test", password: PASSWORD });
    expect(second.status).toBe(409);

    const [row] = await getDb()
      .select()
      .from(users)
      .where(eq(users.email, "aisha@example.test"));
    expect(row).toBeTruthy();
  });

  it("refuses a password too short to be worth hashing", async () => {
    const { status, body } = await signUp({
      email: "short@example.test",
      password: "short",
    });

    expect(status).toBe(422);
    expect(body.error.code).toBe("VALIDATION_FAILED");

    // Refused means refused: no row, so a retry with a real password works.
    const rows = await getDb()
      .select()
      .from(users)
      .where(eq(users.email, "short@example.test"));
    expect(rows).toHaveLength(0);
  });

  it("refuses something that is not an email address", async () => {
    for (const email of ["", "not-an-email", "@example.test", "a@"]) {
      const { status } = await signUp({ email, password: PASSWORD });
      expect(status).toBe(422);
    }
  });

  it("does not echo the password back in a validation complaint", async () => {
    // A validation error that quotes the offending value is the commonest way
    // a password reaches a log: the message gets logged, and the message has
    // the password in it.
    const { body } = await signUp({ email: "bad", password: PASSWORD });
    expect(JSON.stringify(body)).not.toContain(PASSWORD);
  });
});
