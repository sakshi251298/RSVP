import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { sessions, users } from "@/db/schema";
import { GET as ME } from "@/app/api/v1/me/route";
import {
  RESET_TTL_MS,
  completePasswordReset,
  requestPasswordReset,
  resetTokenFor,
} from "@/services/password-reset";
import { signIn, signUp } from "@/services/auth";
import { deriveToken, hashToken } from "@/lib/tokens";
import { outbox } from "../setup";
import { callJson } from "../helpers/call";
import { createSession, createUser } from "../helpers/factories";

/**
 * The reset token itself: how it is derived, what is stored, and what it is
 * worth once it has been spent.
 *
 * This file is about the service, not the route. The route's own obligations —
 * that the answer is identical for an address with no account, and that the
 * limits are enforced — are in `password-reset-route.test.ts`, because they are
 * claims about a `Response` and not about a row.
 */

const PASSWORD = "a-perfectly-ordinary-password";
const NEW_PASSWORD = "an-entirely-different-password";

/**
 * The reset token out of the nth reset message sent to an address.
 *
 * It filters for reset messages rather than taking `outbox.to(email)[n]`,
 * because an account created through signup has a verification mail sitting in
 * front of its reset mail and a positional read would pick up the wrong link —
 * which would then fail in a way that looked like a token bug.
 */
function resetLink(email: string, nth = 0): string {
  const messages = outbox
    .to(email)
    .filter((m) => m.text.includes("/reset-password/"));
  expect(
    messages.length,
    `no reset message ${nth} for ${email} in:\n${outbox
      .to(email)
      .map((m) => m.subject)
      .join("\n")}`,
  ).toBeGreaterThan(nth);
  const match = /\/reset-password\/([^\s]+)/.exec(messages[nth].text);
  expect(match).toBeTruthy();
  return decodeURIComponent(match![1]);
}

async function row(userId: string) {
  const [found] = await getDb().select().from(users).where(eq(users.id, userId));
  return found;
}

describe("asking for a reset link", () => {
  it("mails a link to a registered address", async () => {
    const user = await createUser({ email: "asha@example.test" });

    await requestPasswordReset("asha@example.test");

    const sent = outbox.to("asha@example.test");
    expect(sent).toHaveLength(1);
    expect(sent[0].subject.toLowerCase()).toContain("password");

    // The link in the mail is the token the row's hash was stored for, and it
    // is derived rather than read out of the row — so the two have to agree.
    const token = resetLink("asha@example.test");
    const stored = await row(user.id);
    expect(stored.passwordResetTokenHash).toBe(hashToken(token));
    expect(resetTokenFor(stored)).toBe(token);
  });

  it("stores no usable token, only its digest", async () => {
    const user = await createUser({ email: "digest@example.test" });

    await requestPasswordReset("digest@example.test");
    const token = resetLink("digest@example.test");

    // A database dump without TOKEN_SECRET must yield no working link. The
    // token is an HMAC of (kind, user id, version); nothing but its SHA-256 is
    // written down.
    const stored = await row(user.id);
    for (const value of Object.values(stored)) {
      if (typeof value === "string") expect(value).not.toContain(token);
    }
    expect(stored.passwordResetTokenHash).not.toBe(token);
  });

  it("tells the recipient what to do if they did not ask for it", async () => {
    await createUser({ email: "unasked@example.test", displayName: "Nadia" });

    await requestPasswordReset("unasked@example.test");
    const message = outbox.to("unasked@example.test")[0];
    // Wrapped for mail clients, so the sentences run across line breaks. The
    // assertions are about the words, not about where the lines end.
    const text = message.text.toLowerCase().replace(/\s+/g, " ");

    // A reset link arriving unasked is how somebody learns another person is
    // trying to get into their account. The useful instruction is "ignore it,
    // nothing has changed" — not an alarm they cannot act on.
    expect(text).toContain("if it was not you");
    expect(text).toContain("has not changed");
    // And the two surprises, said in advance: the window, and the sign-out.
    expect(text).toContain("one hour");
    expect(text).toContain("signs you out everywhere");
    expect(message.text).toContain("Hi Nadia,");
  });

  it("puts one link in the message and nothing else of value", async () => {
    const user = await createUser({ email: "onelink@example.test" });

    await requestPasswordReset("onelink@example.test");
    const { text } = outbox.to("onelink@example.test")[0];

    expect(text.match(/https?:\/\//g)).toHaveLength(1);
    // No id, no hash, nothing a forwarded copy of this message should not carry.
    expect(text).not.toContain(user.id);
  });

  it("does not care how the address was capitalised or spaced", async () => {
    await createUser({ email: "case@example.test" });

    await requestPasswordReset("  CASE@Example.TEST  ");

    expect(outbox.to("case@example.test")).toHaveLength(1);
  });

  it("sends nothing at all for an address with no account", async () => {
    await requestPasswordReset("nobody-at-all@example.test");

    expect(outbox.sent).toEqual([]);
  });

  it("replaces the previous link rather than adding a second one", async () => {
    const user = await createUser({ email: "rotate@example.test" });

    await requestPasswordReset("rotate@example.test");
    const first = resetLink("rotate@example.test");
    await requestPasswordReset("rotate@example.test");
    const second = resetLink("rotate@example.test", 1);

    expect(second).not.toBe(first);
    // Two live links into one account is two things to expire and one more to
    // leak, so issuing rotates. The older one stops opening anything.
    expect(await completePasswordReset(first, NEW_PASSWORD)).toEqual({
      ok: false,
      reason: "UNKNOWN",
    });
    expect((await completePasswordReset(second, NEW_PASSWORD)).ok).toBe(true);
    // Two issues, then a completed reset: issuing bumps the version and so
    // does completing, which is what retires the spent link.
    expect((await row(user.id)).passwordResetTokenVersion).toBe(3);
  });

  it("starts from a version that means no link has ever been issued", async () => {
    const user = await createUser({ email: "fresh@example.test" });

    const stored = await row(user.id);
    expect(stored.passwordResetTokenVersion).toBe(0);
    expect(stored.passwordResetTokenHash).toBeNull();
    // There is no version 0 token, so nothing can be minted twice for two
    // different links.
    expect(resetTokenFor(stored)).toBeNull();
    expect(
      await completePasswordReset(deriveToken("password-reset", user.id, 0), NEW_PASSWORD),
    ).toEqual({ ok: false, reason: "UNKNOWN" });
  });
});

describe("following a reset link", () => {
  async function linkFor(email: string) {
    const user = await createUser({ email });
    await requestPasswordReset(email);
    return { user, token: resetLink(email) };
  }

  it("sets the new password", async () => {
    const { user, token } = await linkFor("setit@example.test");
    const before = (await row(user.id)).passwordHash;

    const result = await completePasswordReset(token, NEW_PASSWORD);

    expect(result).toEqual({ ok: true, userId: user.id });
    const after = (await row(user.id)).passwordHash;
    expect(after).not.toBe(before);
    // Argon2id, by the same path signup uses — not a plain hash, and not the
    // password itself.
    expect(after!.startsWith("$argon2id$")).toBe(true);
    expect(after).not.toContain(NEW_PASSWORD);
  });

  it("works once and says so the second time", async () => {
    const { token } = await linkFor("once@example.test");

    expect((await completePasswordReset(token, NEW_PASSWORD)).ok).toBe(true);

    // Spent, not erased. A link somebody has already used must say "that is
    // done" rather than fail blankly — the same choice email verification
    // makes, and for the same reason.
    expect(await completePasswordReset(token, "yet-another-password")).toEqual({
      ok: false,
      reason: "USED",
    });
  });

  it("stops working after an hour", async () => {
    const { token } = await linkFor("stale@example.test");
    const issued = Date.now();

    expect(
      await completePasswordReset(
        token,
        NEW_PASSWORD,
        new Date(issued + RESET_TTL_MS + 1000),
      ),
    ).toEqual({ ok: false, reason: "EXPIRED" });

    // And an hour is the window, not a day: the link is a credential for the
    // account, so it is deliberately shorter-lived than a verification link.
    expect(RESET_TTL_MS).toBe(60 * 60 * 1000);
    expect(
      (
        await completePasswordReset(
          token,
          NEW_PASSWORD,
          new Date(issued + RESET_TTL_MS - 60_000),
        )
      ).ok,
    ).toBe(true);
  });

  it("opens nothing with a token for another kind of link", async () => {
    const { user } = await linkFor("kinds@example.test");

    // The kind is in the HMAC message, so a verification token for the same
    // user at the same version is not a reset token.
    const stored = await row(user.id);
    const wrongKind = deriveToken(
      "email-verification",
      user.id,
      stored.passwordResetTokenVersion,
    );
    expect(await completePasswordReset(wrongKind, NEW_PASSWORD)).toEqual({
      ok: false,
      reason: "UNKNOWN",
    });
  });

  it("refuses a password too short to be one, and leaves the link alive", async () => {
    const { user, token } = await linkFor("short@example.test");
    const before = (await row(user.id)).passwordHash;

    expect(await completePasswordReset(token, "short")).toEqual({
      ok: false,
      reason: "WEAK_PASSWORD",
    });

    // The refusal must not spend the link: the person retypes a longer
    // password on the same page, and a consumed token would send them back to
    // their inbox for a new one.
    expect((await row(user.id)).passwordHash).toBe(before);
    expect((await completePasswordReset(token, NEW_PASSWORD)).ok).toBe(true);
  });

  it("lets the new password sign in and the old one not", async () => {
    // A real account with a real password, so "the old one stops working" is
    // a claim about a password that used to work rather than about a factory
    // row that never had one.
    const email = "signin@example.test";
    expect((await signUp({ email, password: PASSWORD })).ok).toBe(true);
    await requestPasswordReset(email);
    const token = resetLink(email);

    await completePasswordReset(token, NEW_PASSWORD);

    expect((await signIn({ email, password: NEW_PASSWORD })).ok).toBe(true);
    expect((await signIn({ email, password: PASSWORD })).ok).toBe(false);
  });

  it("gives an account that never had a password its first one", async () => {
    // These rows exist — the demo seed, every factory user — and a reset that
    // refused them would be both wrong and an oracle of its own.
    const { token } = await linkFor("nopassword@example.test");

    expect((await completePasswordReset(token, NEW_PASSWORD)).ok).toBe(true);
    expect(
      (await signIn({ email: "nopassword@example.test", password: NEW_PASSWORD }))
        .ok,
    ).toBe(true);
  });

  /**
   * The acceptance criterion with teeth.
   *
   * A reset is what somebody does when they fear their account is compromised:
   * the laptop was stolen, the shared machine was never signed out of, the
   * password turned up in a breach dump. If the attacker's session survives the
   * reset, they keep reading and writing with a credential the new password
   * does not touch, and the reset accomplished nothing at all.
   *
   * Two live sessions, because one proves less than it looks: an
   * implementation that revoked only the row it happened to be holding would
   * pass a single-session test.
   */
  describe("revokes every existing session", () => {
    it("kills both of two live sessions, proved through the ordinary lookup", async () => {
      const user = await createUser({ email: "compromised@example.test" });
      // `user.token` is the first; here is a second, as a different device.
      const phone = await createSession(user.id);

      // Both work before the reset, so the assertion after it is about the
      // reset and not about a token that never worked.
      expect((await callJson(ME, { url: "/api/v1/me", token: user.token })).status).toBe(200);
      expect((await callJson(ME, { url: "/api/v1/me", token: phone })).status).toBe(200);

      await requestPasswordReset("compromised@example.test");
      const token = resetLink("compromised@example.test");
      expect((await completePasswordReset(token, NEW_PASSWORD)).ok).toBe(true);

      // Refused by the lookup every other route goes through, not merely
      // marked in a column somebody still has to remember to read.
      expect((await callJson(ME, { url: "/api/v1/me", token: user.token })).status).toBe(401);
      expect((await callJson(ME, { url: "/api/v1/me", token: phone })).status).toBe(401);

      const rows = await getDb()
        .select()
        .from(sessions)
        .where(eq(sessions.userId, user.id));
      expect(rows).toHaveLength(2);
      for (const session of rows) expect(session.revokedAt).not.toBeNull();
    });

    it("leaves other people's sessions alone", async () => {
      const victim = await createUser({ email: "mine@example.test" });
      const bystander = await createUser({ email: "theirs@example.test" });

      await requestPasswordReset("mine@example.test");
      await completePasswordReset(
        resetLink("mine@example.test"),
        NEW_PASSWORD,
      );

      expect((await callJson(ME, { url: "/api/v1/me", token: victim.token })).status).toBe(401);
      // A `where` clause that lost its user id would show up here and nowhere
      // else.
      expect(
        (await callJson(ME, { url: "/api/v1/me", token: bystander.token })).status,
      ).toBe(200);
    });

    it("revokes nothing when the reset did not happen", async () => {
      const user = await createUser({ email: "failed@example.test" });
      await requestPasswordReset("failed@example.test");
      const token = resetLink("failed@example.test");

      // A refused attempt must not sign the person out: otherwise anyone
      // holding a link could log an account out by submitting a short
      // password at it, over and over.
      expect((await completePasswordReset(token, "short")).ok).toBe(false);
      expect((await callJson(ME, { url: "/api/v1/me", token: user.token })).status).toBe(200);

      expect(
        (await completePasswordReset("not-a-real-token-at-all", NEW_PASSWORD)).ok,
      ).toBe(false);
      expect((await callJson(ME, { url: "/api/v1/me", token: user.token })).status).toBe(200);
    });

    it("keeps the time of a session's first revocation", async () => {
      const user = await createUser({ email: "already-out@example.test" });
      const signedOut = await createSession(user.id, {
        revokedAt: new Date("2026-01-01T00:00:00Z"),
      });

      await requestPasswordReset("already-out@example.test");
      await completePasswordReset(
        resetLink("already-out@example.test"),
        NEW_PASSWORD,
      );

      const [row] = await getDb()
        .select()
        .from(sessions)
        .where(eq(sessions.tokenHash, hashToken(signedOut)));
      expect(row.revokedAt!.toISOString()).toBe("2026-01-01T00:00:00.000Z");
    });
  });

  it("does not verify the email address as a side effect", async () => {
    // Two different claims: "this address reaches you" and "you hold the
    // password". A reset proves the first incidentally, but letting it stand in
    // for verification would let it open the gate that guards sending mail to
    // other people.
    const user = await createUser({
      email: "unverified@example.test",
      verified: false,
    });
    await requestPasswordReset("unverified@example.test");
    const token = resetLink("unverified@example.test");

    expect((await completePasswordReset(token, NEW_PASSWORD)).ok).toBe(true);
    expect((await row(user.id)).emailVerifiedAt).toBeNull();
  });
});
