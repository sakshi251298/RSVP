import { describe, it, expect } from "vitest";
import { POST as SUBMIT } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { PATCH as EDIT_RESPONSE } from "@/app/api/v1/public/rsvp/[token]/route";
import { PUBLIC_WRITE_LIMITS } from "@/lib/rate-limit";
import { callJson } from "../helpers/call";
import {
  createUser,
  createFamily,
  createFamilyMember,
  createEvent,
  createInvitation,
} from "../helpers/factories";

/**
 * The public write endpoints are the only doors in this product that take no
 * account and no session. Throttling them is what stops a stolen or guessed
 * link being hammered, and what stops one IP walking the token space.
 *
 * Two independent buckets, and the tests below prove they are independent: a
 * token is limited however many addresses it arrives from, and an address is
 * limited however many tokens it presents.
 */
async function invited() {
  const host = await createUser();
  const guest = await createUser();
  const event = await createEvent(host.id);
  const family = await createFamily(guest.id, { name: "The Patels" });
  // Somebody has to be in the household for anybody to hold a credential.
  const asha = await createFamilyMember(family.id, { name: "Asha" });
  const { responseToken } = await createInvitation(event.id, family.id);
  return { asha, responseToken };
}

const submit = (token: string, ip: string) =>
  callJson(SUBMIT, {
    url: `/api/v1/public/invitations/${token}/rsvp`,
    method: "POST",
    params: { token },
    json: { status: "YES" },
    ip,
  });

const edit = (token: string, ip: string) =>
  callJson(EDIT_RESPONSE, {
    url: `/api/v1/public/rsvp/${token}`,
    method: "PATCH",
    params: { token },
    json: { status: "MAYBE" },
    ip,
  });

describe("rate limiting the public endpoints", () => {
  it("cuts a token off after its allowance, whatever address it comes from", async () => {
    const { responseToken } = await invited();
    const allowance = PUBLIC_WRITE_LIMITS.perToken.limit;

    for (let i = 0; i < allowance; i += 1) {
      // A new address each time: the token's own bucket is what runs out.
      const { status } = await submit(responseToken, `198.51.100.${i + 1}`);
      expect(status).toBe(200);
    }

    const refused = await submit(responseToken, "198.51.100.200");
    expect(refused.status).toBe(429);
    expect(refused.body.error.code).toBe("RATE_LIMITED");
    // Nothing about the household or the link is said to a caller being
    // throttled.
    expect(JSON.stringify(refused.body)).not.toContain(responseToken);
  });

  it("tells the caller when to come back", async () => {
    const { responseToken } = await invited();
    for (let i = 0; i < PUBLIC_WRITE_LIMITS.perToken.limit; i += 1) {
      await submit(responseToken, "198.51.100.21");
    }

    const response = await callJson(SUBMIT, {
      url: `/api/v1/public/invitations/${responseToken}/rsvp`,
      method: "POST",
      params: { token: responseToken },
      json: { status: "YES" },
      ip: "198.51.100.21",
    });
    expect(response.status).toBe(429);
    expect(response.body.error.retryAfterSeconds).toBeGreaterThan(0);
    expect(response.body.error.retryAfterSeconds).toBeLessThanOrEqual(
      PUBLIC_WRITE_LIMITS.perToken.windowMs / 1000,
    );
  });

  it("cuts an address off even while it presents a new token each time", async () => {
    const allowance = PUBLIC_WRITE_LIMITS.perIp.limit;
    const attacker = "198.51.100.66";

    // Guessing: every token is different, so no token bucket ever fills.
    for (let i = 0; i < allowance; i += 1) {
      const { status } = await submit(`guess-${i}`, attacker);
      expect(status).toBe(404);
    }

    const refused = await submit("guess-next", attacker);
    expect(refused.status).toBe(429);

    // And the throttle is on the address, not on the guesses: a real link from
    // the same address is refused too.
    const { responseToken } = await invited();
    expect((await submit(responseToken, attacker)).status).toBe(429);

    // Somebody else's connection is untouched.
    expect((await submit(responseToken, "198.51.100.67")).status).toBe(200);
  });

  it("limits changes to an answer, not only first answers", async () => {
    const { responseToken } = await invited();
    expect((await submit(responseToken, "198.51.100.71")).status).toBe(200);

    let refusals = 0;
    for (let i = 0; i < PUBLIC_WRITE_LIMITS.perToken.limit + 2; i += 1) {
      const { status } = await edit(responseToken, "198.51.100.71");
      if (status === 429) refusals += 1;
    }
    expect(refusals).toBeGreaterThan(0);
  });

  it("does not throttle reading an invitation", async () => {
    const { responseToken } = await invited();
    for (let i = 0; i < PUBLIC_WRITE_LIMITS.perToken.limit; i += 1) {
      await submit(responseToken, "198.51.100.81");
    }
    expect((await submit(responseToken, "198.51.100.81")).status).toBe(429);

    const { GET } = await import("@/app/api/v1/public/rsvp/[token]/route");
    const read = await callJson(GET, {
      url: `/api/v1/public/rsvp/${responseToken}`,
      params: { token: responseToken },
      ip: "198.51.100.81",
    });
    expect(read.status).toBe(200);
  });
});
