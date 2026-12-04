import { describe, it, expect } from "vitest";
import { POST as resend } from "@/app/api/v1/auth/verification/resend/route";
import { RESEND_LIMITS } from "@/auth/verification-limit";
import { issueVerification, verifyEmail } from "@/services/email-verification";
import { callJson, callRoute } from "../helpers/call";
import { createUser } from "../helpers/factories";
import { outbox } from "../setup";

/**
 * Asking for the link again.
 *
 * The endpoint takes a session and no email address, which is the whole of its
 * threat model: there is nothing here to enumerate, because the only address it
 * will ever send to is the one on the account already holding the credential.
 * The limit is therefore not protecting the application from discovery — it is
 * protecting a person's inbox, and the sending reputation of the domain, from
 * somebody holding down a button.
 */

const IP = "203.0.113.42";

/** The link out of the most recent message sent to an address. */
function latestLink(email: string): string {
  const sent = outbox.to(email);
  const last = sent[sent.length - 1];
  expect(last).toBeTruthy();
  const match = /\/verify\/([A-Za-z0-9_-]+)/.exec(last.text);
  expect(match).toBeTruthy();
  return decodeURIComponent(match![1]);
}

describe("re-sending a verification link", () => {
  it("sends a fresh link to the account's own address", async () => {
    const user = await createUser({ verified: false });

    const response = await callRoute(resend, {
      url: "/api/v1/auth/verification/resend",
      method: "POST",
      token: user.token,
      ip: IP,
    });

    expect(response.status).toBe(204);
    expect(outbox.to(user.email)).toHaveLength(1);
    expect(await verifyEmail(latestLink(user.email))).toMatchObject({
      ok: true,
      email: user.email,
    });
  });

  it("takes no address from the caller, so there is nothing to enumerate", async () => {
    const user = await createUser({ verified: false });
    const victim = await createUser({ verified: false });

    await callRoute(resend, {
      url: "/api/v1/auth/verification/resend",
      method: "POST",
      token: user.token,
      ip: IP,
      json: { email: victim.email },
    });

    // The body was ignored entirely: the message went to the session's owner.
    expect(outbox.to(victim.email)).toHaveLength(0);
    expect(outbox.to(user.email)).toHaveLength(1);
  });

  it("retires the previous link", async () => {
    const user = await createUser({ verified: false });
    const first = await issueVerification(user.id);

    await callRoute(resend, {
      url: "/api/v1/auth/verification/resend",
      method: "POST",
      token: user.token,
      ip: IP,
    });

    const second = latestLink(user.email);
    expect(second).not.toBe(first);
    // One live link per account. Two would be two things to expire.
    expect(await verifyEmail(first)).toEqual({ ok: false, reason: "UNKNOWN" });
    expect(await verifyEmail(second)).toMatchObject({ ok: true });
  });

  it("refuses an account that is already verified, and says so", async () => {
    const user = await createUser();

    const { status, body } = await callJson(resend, {
      url: "/api/v1/auth/verification/resend",
      method: "POST",
      token: user.token,
      ip: IP,
    });

    expect(status).toBe(409);
    expect(body.error.code).toBe("ALREADY_VERIFIED");
    expect(outbox.to(user.email)).toHaveLength(0);
  });

  it("refuses a caller with no session", async () => {
    const response = await callRoute(resend, {
      url: "/api/v1/auth/verification/resend",
      method: "POST",
      ip: IP,
    });

    expect(response.status).toBe(401);
    expect(outbox.sent).toHaveLength(0);
  });

  it("stops after the per-account limit, with a retry-after", async () => {
    const user = await createUser({ verified: false });

    for (let i = 0; i < RESEND_LIMITS.perAccount.limit; i += 1) {
      const ok = await callRoute(resend, {
        url: "/api/v1/auth/verification/resend",
        method: "POST",
        token: user.token,
        // A different address each time: the per-account bucket must hold on
        // its own, or a sender who moves between addresses is unlimited.
        ip: `198.51.100.${i + 1}`,
      });
      expect(ok.status).toBe(204);
    }

    const refused = await callRoute(resend, {
      url: "/api/v1/auth/verification/resend",
      method: "POST",
      token: user.token,
      ip: "198.51.100.200",
    });

    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    // And the refusal cost the inbox nothing.
    expect(outbox.to(user.email)).toHaveLength(RESEND_LIMITS.perAccount.limit);
  });

  it("stops one address spending every account's allowance", async () => {
    // Each of these accounts is well inside its own per-account bucket; the
    // only thing they share is where the requests come from.
    let refusals = 0;
    for (let i = 0; i < RESEND_LIMITS.perIp.limit + 2; i += 1) {
      const user = await createUser({ verified: false });
      const response = await callRoute(resend, {
        url: "/api/v1/auth/verification/resend",
        method: "POST",
        token: user.token,
        ip: IP,
      });
      if (response.status === 429) refusals += 1;
    }

    expect(refusals).toBeGreaterThan(0);
  });
});
