import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { users } from "@/db/schema";
import { deriveToken, hashToken } from "@/lib/tokens";
import {
  VERIFICATION_TTL_MS,
  issueVerification,
  verifyEmail,
} from "@/services/email-verification";
import { createUser } from "../helpers/factories";

/**
 * Email verification, at the service seam.
 *
 * The service is where the rules live — the routes and the pages in front of
 * it only translate its answers — so this file is the specification for them:
 * what a link does the first time, the second time, after it expires, and
 * after a new one is issued.
 *
 * The assertions reach into the `users` row in exactly one place, the one that
 * proves nothing usable is stored. Everywhere else the token goes in and a
 * result comes out, because that is all a caller has.
 */

const row = async (id: string) => {
  const [found] = await getDb().select().from(users).where(eq(users.id, id));
  return found;
};

describe("issuing a verification link", () => {
  it("derives the token rather than storing it", async () => {
    const user = await createUser({ verified: false });
    const token = await issueVerification(user.id);

    const stored = await row(user.id);

    // The token is reproducible from (kind, id, version) by anyone holding
    // TOKEN_SECRET, and from nothing else. This is the whole of the pattern:
    // the link can be re-sent without rotating, and a database dump without
    // the secret is not a set of working links.
    expect(token).toBe(
      deriveToken("email-verification", user.id, stored.verificationTokenVersion),
    );

    // Only the hash is at rest, and the token appears in no column.
    expect(stored.verificationTokenHash).toBe(hashToken(token));
    expect(Object.values(stored)).not.toContain(token);
  });

  it("gives the same link again when nothing has been rotated", async () => {
    const user = await createUser({ verified: false });

    const first = await issueVerification(user.id);
    const again = deriveToken("email-verification", user.id, 1);

    expect(first).toBe(again);
  });

  it("sets an expiry, because a bare digest has no room for one", async () => {
    const now = new Date("2026-06-01T12:00:00.000Z");
    const user = await createUser({ verified: false });

    await issueVerification(user.id, now);

    expect((await row(user.id)).verificationExpiresAt).toEqual(
      new Date(now.getTime() + VERIFICATION_TTL_MS),
    );
  });

  it("mints a different token for every account", async () => {
    const one = await createUser({ verified: false });
    const two = await createUser({ verified: false });

    expect(await issueVerification(one.id)).not.toBe(
      await issueVerification(two.id),
    );
  });
});

describe("following a verification link", () => {
  it("verifies the account", async () => {
    const user = await createUser({ verified: false });
    const token = await issueVerification(user.id);

    const result = await verifyEmail(token);

    expect(result).toMatchObject({ ok: true, email: user.email });
    expect((await row(user.id)).emailVerifiedAt).not.toBeNull();
  });

  it("is single use: a second visit says so rather than failing blankly", async () => {
    const user = await createUser({ verified: false });
    const token = await issueVerification(user.id);

    expect(await verifyEmail(token)).toMatchObject({ ok: true });
    expect(await verifyEmail(token)).toEqual({
      ok: false,
      reason: "ALREADY_VERIFIED",
    });
  });

  it("refuses an expired link, and says it is expired", async () => {
    const issued = new Date("2026-06-01T12:00:00.000Z");
    const user = await createUser({ verified: false });
    const token = await issueVerification(user.id, issued);

    const late = new Date(issued.getTime() + VERIFICATION_TTL_MS + 1000);
    expect(await verifyEmail(token, late)).toEqual({
      ok: false,
      reason: "EXPIRED",
    });

    // And it did not verify the account on the way past.
    expect((await row(user.id)).emailVerifiedAt).toBeNull();
  });

  it("still works on the last millisecond before it expires", async () => {
    const issued = new Date("2026-06-01T12:00:00.000Z");
    const user = await createUser({ verified: false });
    const token = await issueVerification(user.id, issued);

    const edge = new Date(issued.getTime() + VERIFICATION_TTL_MS);
    expect(await verifyEmail(token, edge)).toMatchObject({ ok: true });
  });

  it("refuses a token nobody was issued", async () => {
    await createUser({ verified: false });

    expect(await verifyEmail("not-a-token-anybody-holds")).toEqual({
      ok: false,
      reason: "UNKNOWN",
    });
  });

  it("refuses a token minted for another kind of link", async () => {
    const user = await createUser({ verified: false });
    await issueVerification(user.id);

    // The kind is part of the HMAC message, so an invitation token for this
    // same id is a different value and matches nothing here.
    expect(await verifyEmail(deriveToken("invitation", user.id, 1))).toEqual({
      ok: false,
      reason: "UNKNOWN",
    });
  });

  it("stops matching once a new link is issued", async () => {
    const user = await createUser({ verified: false });
    const old = await issueVerification(user.id);

    const fresh = await issueVerification(user.id);
    expect(fresh).not.toBe(old);

    // The version moved, so the old digest matches no row at all — which is
    // what makes a re-send a rotation rather than two live links.
    expect(await verifyEmail(old)).toEqual({ ok: false, reason: "UNKNOWN" });
    expect(await verifyEmail(fresh)).toMatchObject({ ok: true });
  });

  it("leaves another account alone", async () => {
    const mine = await createUser({ verified: false });
    const theirs = await createUser({ verified: false });
    const token = await issueVerification(mine.id);
    await issueVerification(theirs.id);

    await verifyEmail(token);

    expect((await row(theirs.id)).emailVerifiedAt).toBeNull();
  });
});
