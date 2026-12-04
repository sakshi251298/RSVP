import { describe, it, expect } from "vitest";
import { GET } from "@/app/api/v1/me/route";
import { callJson } from "../helpers/call";
import { createUser, createSession } from "../helpers/factories";

describe("GET /api/v1/me — the session mechanism later tickets scope ownership with", () => {
  it("identifies the user behind a valid bearer token", async () => {
    const user = await createUser({ email: "owner@example.test" });

    const { status, body } = await callJson(GET, {
      url: "/api/v1/me",
      token: user.token,
    });

    expect(status).toBe(200);
    // `role` joined the body in KAN-18. Still an exact match rather than a
    // `toMatchObject`: this endpoint reports the caller's own identity, and
    // the test should fail if a field nobody decided to publish appears in it.
    expect(body).toEqual({
      id: user.id,
      email: "owner@example.test",
      role: "USER",
    });
  });

  it("refuses a request with no Authorization header", async () => {
    const { status } = await callJson(GET, { url: "/api/v1/me" });
    expect(status).toBe(401);
  });

  it("refuses a token that matches no session", async () => {
    await createUser();

    const { status } = await callJson(GET, {
      url: "/api/v1/me",
      token: "not-a-real-token",
    });

    expect(status).toBe(401);
  });

  it("refuses an expired session", async () => {
    const user = await createUser();
    const expired = await createSession(user.id, {
      expiresAt: new Date(Date.now() - 1000),
    });

    const { status } = await callJson(GET, {
      url: "/api/v1/me",
      token: expired,
    });

    expect(status).toBe(401);
  });

  it("refuses a revoked session", async () => {
    const user = await createUser();
    const revoked = await createSession(user.id, { revokedAt: new Date() });

    const { status } = await callJson(GET, {
      url: "/api/v1/me",
      token: revoked,
    });

    expect(status).toBe(401);
  });

  it("tells two users apart", async () => {
    const alice = await createUser({ email: "alice@example.test" });
    const bob = await createUser({ email: "bob@example.test" });

    const asAlice = await callJson(GET, { url: "/api/v1/me", token: alice.token });
    const asBob = await callJson(GET, { url: "/api/v1/me", token: bob.token });

    expect(asAlice.body.email).toBe("alice@example.test");
    expect(asBob.body.email).toBe("bob@example.test");
    expect(asAlice.body.id).not.toBe(asBob.body.id);
  });
});
