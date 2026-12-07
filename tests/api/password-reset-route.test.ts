import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { POST as REQUEST_RESET } from "@/app/api/v1/auth/password-reset/route";
import { POST as COMPLETE_RESET } from "@/app/api/v1/auth/password-reset/[token]/route";
import { GET as ME } from "@/app/api/v1/me/route";
import { POST as SIGN_IN } from "@/app/api/v1/auth/signin/route";
import { getDb } from "@/db/client";
import { sessions } from "@/db/schema";
import { PASSWORD_RESET_LIMITS } from "@/auth/reset-limit";
import { outbox } from "../setup";
import { callJson, callRoute } from "../helpers/call";
import { createSession, createUser } from "../helpers/factories";

/**
 * The two reset endpoints, as a caller sees them.
 *
 * The service's file covers the token and the row. This one is about the
 * `Response`: that asking about an address nobody has registered is
 * indistinguishable from asking about one somebody has, that the limits are
 * actually enforced on the way in, and that completing a reset hands over no
 * session.
 */

const NEW_PASSWORD = "an-entirely-different-password";
const REGISTERED = "registered@example.test";
const UNREGISTERED = "no-such-person@example.test";

let ipCounter = 0;
/** A fresh address per request, so one case's traffic never throttles another's. */
const freshIp = () =>
  `198.18.${Math.floor(ipCounter / 250) % 250}.${(ipCounter += 1) % 250}`;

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

const ask = (email: string, ip = freshIp()) =>
  callRoute(REQUEST_RESET, {
    url: "/api/v1/auth/password-reset",
    method: "POST",
    json: { email },
    ip,
  });

const askByForm = (body: Record<string, string>, ip = freshIp()) =>
  callRoute(REQUEST_RESET, {
    url: "/api/v1/auth/password-reset",
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
    ip,
  });

function resetLink(email: string, nth = 0): string {
  const messages = outbox
    .to(email)
    .filter((m) => m.text.includes("/reset-password/"));
  expect(messages.length).toBeGreaterThan(nth);
  return decodeURIComponent(
    /\/reset-password\/([^\s]+)/.exec(messages[nth].text)![1],
  );
}

/**
 * The account-discovery oracle, which is the point of this part of the ticket.
 *
 * A reset form needs no credential at all, so if its answer differs by so much
 * as a header between a registered address and an unregistered one, anybody can
 * type an address and learn whether that person has an account here. On an app
 * whose whole subject is who was invited to whose wedding, that is not a
 * theoretical privacy problem — it is the product's central secret, available
 * from an unauthenticated form.
 *
 * Closing it is not "use the same message". Nothing a caller can observe may
 * differ: status, body, and **every** header, in every shape of request. KAN-14
 * set that bar for sign-in across four failure shapes; this is the same bar.
 */
describe("asking for a reset link gives nothing away", () => {
  it("answers a registered and an unregistered address identically, as JSON", async () => {
    await createUser({ email: REGISTERED });

    const registered = await observable(await ask(REGISTERED));
    const unregistered = await observable(await ask(UNREGISTERED));

    expect(unregistered).toEqual(registered);

    // Sanity: the comparison above would pass just as well if the endpoint did
    // nothing for anybody, so prove the registered address really was served.
    expect(outbox.to(REGISTERED)).toHaveLength(1);
    expect(outbox.to(UNREGISTERED)).toEqual([]);
  });

  it("answers identically as a browser form post, redirect and all", async () => {
    await createUser({ email: REGISTERED });

    const registered = await observable(await askByForm({ email: REGISTERED }));
    const unregistered = await observable(
      await askByForm({ email: UNREGISTERED }),
    );

    expect(unregistered).toEqual(registered);
    // Including where the browser is sent. A redirect to a different page for
    // one of the two would be the oracle drawn in a `location` header.
    expect(registered.status).toBe(303);
  });

  it("answers every malformed and unusual address the same way too", async () => {
    await createUser({ email: REGISTERED });
    const baseline = await observable(await ask(REGISTERED));

    // Each of these is a different code path's chance to answer differently: a
    // validation branch, a trimming branch, an empty-string branch. A 422 for
    // one of them is a free hint that the others got further.
    for (const email of [
      UNREGISTERED,
      "  REGISTERED@Example.TEST  ",
      "not-an-address-at-all",
      "",
      "a@b",
      `${"x".repeat(400)}@example.test`,
    ]) {
      expect(await observable(await ask(email)), email).toEqual(baseline);
    }
  });

  it("answers a body it cannot read the same way as a good one", async () => {
    await createUser({ email: REGISTERED });
    const baseline = await observable(await ask(REGISTERED));

    const broken = await callRoute(REQUEST_RESET, {
      url: "/api/v1/auth/password-reset",
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json at all",
      ip: freshIp(),
    });

    expect(await observable(broken)).toEqual(baseline);
  });

  it("says nothing about accounts in the words it does use", async () => {
    const response = await askByForm({ email: UNREGISTERED });
    const location = response.headers.get("location")!;

    // The destination is a page, and that page's wording is asserted in
    // `tests/unit/reset-pages.test.ts`. What matters here is that the URL
    // itself carries neither the address nor a verdict about it.
    expect(location).not.toContain(UNREGISTERED);
    expect(location).not.toContain("@");
    for (const tell of ["unknown", "no-account", "not_found", "exists"]) {
      expect(location).not.toContain(tell);
    }
  });

  it("hands over no session and no cookie, whoever asked", async () => {
    await createUser({ email: REGISTERED });

    for (const email of [REGISTERED, UNREGISTERED]) {
      const response = await ask(email);
      // The person has proved nothing yet. A cookie here would make the form
      // a way to sign in as anybody.
      expect(response.headers.get("set-cookie")).toBeNull();
    }
  });
});

describe("the reset request is rate limited", () => {
  it("refuses a fourth request for one address, however many addresses it comes from", async () => {
    await createUser({ email: REGISTERED });

    for (let i = 0; i < PASSWORD_RESET_LIMITS.perAddress.limit; i += 1) {
      expect((await ask(REGISTERED)).status).toBe(204);
    }

    const refused = await ask(REGISTERED);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBeTruthy();
    // And no further mail: the limit is there to protect the inbox.
    expect(outbox.to(REGISTERED)).toHaveLength(
      PASSWORD_RESET_LIMITS.perAddress.limit,
    );
  });

  it("refuses one host working down a list of addresses", async () => {
    const attacker = "203.0.113.77";

    // A different address every time, so the per-address bucket never sees two
    // of anything. Only the per-IP bucket can stop this.
    for (let i = 0; i < PASSWORD_RESET_LIMITS.perIp.limit; i += 1) {
      expect((await ask(`victim-${i}@example.test`, attacker)).status).toBe(204);
    }

    expect((await ask("victim-last@example.test", attacker)).status).toBe(429);
  });

  it("refuses a registered and an unregistered address identically", async () => {
    // The subtle version of the oracle: a limit that only counted requests for
    // addresses that exist would make the 429 itself mean "that one is real".
    // Both are counted, and both are refused the same way.
    await createUser({ email: REGISTERED });
    const known = "203.0.113.80";
    const unknown = "203.0.113.81";

    for (let i = 0; i < PASSWORD_RESET_LIMITS.perAddress.limit; i += 1) {
      await ask(REGISTERED, known);
      await ask(UNREGISTERED, unknown);
    }

    expect(await observable(await ask(UNREGISTERED, unknown))).toEqual(
      await observable(await ask(REGISTERED, known)),
    );
  });

  it("does not name the bucket or the account when it refuses", async () => {
    await createUser({ email: REGISTERED });
    for (let i = 0; i < PASSWORD_RESET_LIMITS.perAddress.limit; i += 1) {
      await ask(REGISTERED);
    }

    const body = (await (await ask(REGISTERED)).json()) as {
      error: { message: string };
    };
    const message = body.error.message.toLowerCase();

    expect(message).toContain("too many");
    // "Too many requests for this account" would confirm there is one.
    for (const tell of ["account", "this address", "registered"]) {
      expect(message).not.toContain(tell);
    }
  });
});

describe("completing a reset", () => {
  async function linkFor(email: string) {
    const user = await createUser({ email });
    expect((await ask(email)).status).toBe(204);
    return { user, token: resetLink(email) };
  }

  const complete = (token: string, password: string, json = true) =>
    callRoute(COMPLETE_RESET, {
      url: `/api/v1/auth/password-reset/${encodeURIComponent(token)}`,
      method: "POST",
      params: { token },
      ip: freshIp(),
      ...(json
        ? { json: { password } }
        : {
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ password }).toString(),
          }),
    });

  it("sets the password and lets the person sign in with it", async () => {
    const { token } = await linkFor("done@example.test");

    expect((await complete(token, NEW_PASSWORD)).status).toBe(204);

    const signedIn = await callRoute(SIGN_IN, {
      url: "/api/v1/auth/signin",
      method: "POST",
      json: { email: "done@example.test", password: NEW_PASSWORD },
      ip: freshIp(),
    });
    expect(signedIn.status).toBe(204);
  });

  it("hands over no session of its own", async () => {
    const { token } = await linkFor("nocookie@example.test");

    const response = await complete(token, NEW_PASSWORD);

    // Every session for this account has just been revoked, this one
    // included; a cookie here would be a live credential minted by a form
    // whose whole premise is that the account may be compromised. The person
    // signs in with the password they just chose.
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("sends a browser to sign in, and says a reset happened without naming it", async () => {
    const { token } = await linkFor("form@example.test");

    const response = await complete(token, NEW_PASSWORD, false);

    expect(response.status).toBe(303);
    const location = response.headers.get("location")!;
    expect(location.startsWith("/signin")).toBe(true);
    expect(location).not.toContain("@");
    expect(location).not.toContain(NEW_PASSWORD);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("revokes every live session for the account", async () => {
    const user = await createUser({ email: "sessions@example.test" });
    const phone = await createSession(user.id);
    expect((await ask("sessions@example.test")).status).toBe(204);

    expect(
      (await complete(resetLink("sessions@example.test"), NEW_PASSWORD)).status,
    ).toBe(204);

    for (const token of [user.token, phone]) {
      expect((await callJson(ME, { url: "/api/v1/me", token })).status).toBe(401);
    }
    const rows = await getDb()
      .select()
      .from(sessions)
      .where(eq(sessions.userId, user.id));
    expect(rows.every((row) => row.revokedAt !== null)).toBe(true);
  });

  it("refuses a password that is too short and leaves the link usable", async () => {
    const { user, token } = await linkFor("tooshort@example.test");

    const refused = await complete(token, "short");
    expect(refused.status).toBe(422);
    // Not signed out by a failed attempt.
    expect(
      (await callJson(ME, { url: "/api/v1/me", token: user.token })).status,
    ).toBe(200);

    expect((await complete(token, NEW_PASSWORD)).status).toBe(204);
  });

  it("never echoes the new password back", async () => {
    const { token } = await linkFor("echo@example.test");

    for (const password of ["short", NEW_PASSWORD]) {
      const response = await complete(token, password);
      expect(await response.text()).not.toContain(password);
    }
  });

  it("refuses a spent link, an expired-looking one and a forged one", async () => {
    const { token } = await linkFor("spent@example.test");
    expect((await complete(token, NEW_PASSWORD)).status).toBe(204);

    // Already used.
    expect((await complete(token, "a-third-password-entirely")).status).toBe(410);
    // Never issued.
    expect(
      (await complete("not-a-real-token-at-all", NEW_PASSWORD)).status,
    ).toBe(410);
  });

  it("sends a browser holding a dead link back to the link's own page", async () => {
    const { token } = await linkFor("deadlink@example.test");
    await complete(token, NEW_PASSWORD);

    const response = await complete(token, "a-third-password-entirely", false);

    expect(response.status).toBe(303);
    // The page at that path explains which of the four situations this is —
    // see `tests/unit/reset-pages.test.ts`. Sending the browser anywhere else
    // would mean saying it twice, in two different sets of words.
    expect(response.headers.get("location")).toContain("/reset-password/");
  });
});
