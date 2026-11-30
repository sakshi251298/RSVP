import { describe, it, expect } from "vitest";
import { hashPassword, verifyPassword } from "@/auth/password";

/**
 * The one thing in this app that turns a password into something storable.
 *
 * The assertions are about properties a reader would want to check by hand —
 * that the stored string is Argon2id, that it does not contain the password,
 * that two people choosing the same password do not get the same row — not
 * about a particular digest, which would pin the cost parameters and break the
 * day they are raised.
 */
const PASSWORD = "correct horse battery staple";

describe("password hashing", () => {
  it("produces an Argon2id hash that does not contain the password", async () => {
    const hash = await hashPassword(PASSWORD);

    // The PHC prefix is the part that says which algorithm will be used to
    // verify. `argon2i` or `argon2d` here would be a different, weaker choice
    // silently in place.
    expect(hash.startsWith("$argon2id$")).toBe(true);
    expect(hash).not.toContain(PASSWORD);
    expect(hash).not.toContain("battery");
  });

  it("salts, so the same password twice gives two different hashes", async () => {
    const [a, b] = await Promise.all([
      hashPassword(PASSWORD),
      hashPassword(PASSWORD),
    ]);

    // Without a per-hash salt, two users with the same password share a row
    // value and a stolen table tells an attacker which accounts to attack once.
    expect(a).not.toEqual(b);
    expect(await verifyPassword(a, PASSWORD)).toBe(true);
    expect(await verifyPassword(b, PASSWORD)).toBe(true);
  });

  it("accepts the right password and refuses a wrong one", async () => {
    const hash = await hashPassword(PASSWORD);

    expect(await verifyPassword(hash, PASSWORD)).toBe(true);
    expect(await verifyPassword(hash, "incorrect horse battery staple")).toBe(
      false,
    );
    expect(await verifyPassword(hash, "")).toBe(false);
    // Case and whitespace are part of the password, not noise to be trimmed.
    expect(await verifyPassword(hash, PASSWORD.toUpperCase())).toBe(false);
    expect(await verifyPassword(hash, ` ${PASSWORD}`)).toBe(false);
  });

  it("refuses rather than throws when there is no hash to check against", async () => {
    // A user row with a null `password_hash` is a real state: the demo seed and
    // every test factory user is one, and emailed-link sign-in will add more.
    // Sign-in must read that as "wrong password", not crash into a 500 — and
    // must not answer faster than a real check, or the timing says the account
    // exists but has no password, which is itself worth knowing.
    expect(await verifyPassword(null, PASSWORD)).toBe(false);
    expect(await verifyPassword("", PASSWORD)).toBe(false);
    // A corrupt or truncated hash is the same answer, not an exception.
    expect(await verifyPassword("$argon2id$garbage", PASSWORD)).toBe(false);
    expect(await verifyPassword("not a hash at all", PASSWORD)).toBe(false);
  });

  it("accepts a long passphrase and the full range of characters", async () => {
    // Byte-truncating at 72 like bcrypt, or choking on non-ASCII, would make a
    // strong passphrase weaker than it looks.
    const long = "Ω".repeat(200) + "🔐 a-very-long-passphrase";
    const hash = await hashPassword(long);

    expect(await verifyPassword(hash, long)).toBe(true);
    expect(await verifyPassword(hash, long.slice(0, -1))).toBe(false);
  });
});
