import { describe, it, expect } from "vitest";
import { POST as signUp } from "@/app/api/v1/auth/signup/route";
import { POST as createEvent } from "@/app/api/v1/events/route";
import { POST as invite } from "@/app/api/v1/events/[id]/invitations/route";
import { verifyEmail } from "@/services/email-verification";
import { callJson, callRoute } from "../helpers/call";
import {
  createEvent as eventRow,
  createFamily,
  createFamilyMember,
  createUser,
} from "../helpers/factories";
import { outbox } from "../setup";

/**
 * What a new account can and cannot do before it proves its address.
 *
 * Tested through the routes, not the services, because the question is about
 * what a caller can get the application to do. The gate lives in the services
 * (so a new route cannot forget it), and these tests would hold whatever the
 * route handlers looked like.
 */

const PASSWORD = "a-perfectly-ordinary-passphrase";

/** Sign up for real and come back with the session the person was given. */
async function signUpFresh(email: string): Promise<string> {
  const response = await callRoute(signUp, {
    url: "/api/v1/auth/signup",
    json: { email, password: PASSWORD, displayName: "Nadia" },
    ip: "198.51.100.7",
  });
  expect(response.status).toBe(201);

  const cookie = response.headers.get("set-cookie") ?? "";
  const token = /rsvp_session=([^;]+)/.exec(cookie)?.[1];
  expect(token).toBeTruthy();
  return token!;
}

/** The link out of the message that was actually sent. */
function verificationLinkIn(email: string): string {
  const [message] = outbox.to(email);
  expect(message).toBeTruthy();
  const match = /\/verify\/([A-Za-z0-9_-]+)/.exec(message.text);
  expect(match).toBeTruthy();
  return decodeURIComponent(match![1]);
}

describe("signing up", () => {
  it("sends a verification link to the address that was claimed", async () => {
    const email = "nadia@example.test";
    await signUpFresh(email);

    const sent = outbox.to(email);
    expect(sent).toHaveLength(1);
    expect(sent[0].subject.toLowerCase()).toContain("confirm");
    expect(sent[0].text).toContain("/verify/");
  });

  it("sends the link to nobody else", async () => {
    await signUpFresh("nadia@example.test");
    expect(outbox.sent).toHaveLength(1);
  });

  it("still signs the person in, because signing up is not gated", async () => {
    // The account is unverified and that is fine: it has a session, it can
    // read its own things, and the gate is about reaching other people.
    const token = await signUpFresh("nadia@example.test");
    expect(token.length).toBeGreaterThan(0);
  });

  it("issues a link that verifies the account", async () => {
    const email = "nadia@example.test";
    await signUpFresh(email);

    expect(await verifyEmail(verificationLinkIn(email))).toMatchObject({
      ok: true,
      email,
    });
  });

  it("puts nothing but the link in the message — no password, no session", async () => {
    const email = "nadia@example.test";
    const session = await signUpFresh(email);
    const [message] = outbox.to(email);

    expect(message.text).not.toContain(PASSWORD);
    expect(message.text).not.toContain(session);
  });
});

describe("an unverified account", () => {
  it("cannot create an event", async () => {
    const session = await signUpFresh("nadia@example.test");
    // The session cookie is not the API credential; the bearer token is. The
    // signup response hands back the same opaque token in the cookie.
    const { status, body } = await callJson(createEvent, {
      url: "/api/v1/events",
      token: session,
      json: { title: "Diwali", timezone: "America/Chicago" },
    });

    expect(status).toBe(403);
    expect(body.error.code).toBe("EMAIL_UNVERIFIED");
    // It says what to do, not merely that the door is shut.
    expect(body.error.message.toLowerCase()).toContain("email");
  });

  it("cannot invite a household", async () => {
    const host = await createUser({ verified: false });
    const family = await createFamily(host.id);
    await createFamilyMember(family.id, { email: "guest@example.test" });

    // An event this host already has — written by the factory, because the
    // API would not let an unverified host create one. The invite is still
    // refused, since the invite is the part that reaches other people.
    const event = await eventRow(host.id);

    const { status, body } = await callJson(invite, {
      url: `/api/v1/events/${event.id}/invitations`,
      token: host.token,
      params: { id: event.id },
      json: { familyId: family.id },
    });

    expect(status).toBe(403);
    expect(body.error.code).toBe("EMAIL_UNVERIFIED");
    // And not one message went out.
    expect(outbox.to("guest@example.test")).toHaveLength(0);
  });

  it("can still keep its own households", async () => {
    // Not gated: a person may set up their family list while the mail is in
    // flight. Nothing here reaches anybody.
    const host = await createUser({ verified: false });
    const family = await createFamily(host.id);
    expect(family.ownerId).toBe(host.id);
  });
});

describe("a verified account", () => {
  it("can create an event and invite a household", async () => {
    const email = "nadia@example.test";
    const session = await signUpFresh(email);
    expect(await verifyEmail(verificationLinkIn(email))).toMatchObject({
      ok: true,
    });

    const created = await callJson(createEvent, {
      url: "/api/v1/events",
      token: session,
      json: { title: "Diwali", timezone: "America/Chicago" },
    });
    expect(created.status).toBe(201);

    const family = await createFamily(created.body.hostId);
    await createFamilyMember(family.id, { email: "guest@example.test" });

    const invited = await callJson(invite, {
      url: `/api/v1/events/${created.body.id}/invitations`,
      token: session,
      params: { id: created.body.id },
      json: { familyId: family.id },
    });

    expect(invited.status).toBe(201);
    expect(outbox.to("guest@example.test")).toHaveLength(1);
  });
});
