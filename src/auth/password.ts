import { hash, verify } from "@node-rs/argon2";

/**
 * Argon2id, by its numeric value rather than through the library's `Algorithm`
 * enum.
 *
 * `Algorithm` is declared as an **ambient** `const enum`, which `tsc` refuses
 * to read under this project's `isolatedModules` — the value would have to be
 * inlined at compile time from a declaration file that emits no runtime
 * object. So the constant is written out here, with the test that asserts the
 * stored hash starts with `$argon2id$` standing guard over it: get this number
 * wrong and that test fails rather than the app quietly hashing with Argon2d.
 *
 * (0 is Argon2d, 1 is Argon2i, 2 is Argon2id.)
 */
const ARGON2ID = 2;

/**
 * Passwords in, storable strings out. The only file in this app that knows what
 * a password looks like.
 *
 * **Argon2id, not a plain hash.** `lib/tokens` hashes session and invitation
 * tokens with a bare SHA-256, and that is right there and wrong here. Those
 * tokens are 32 bytes of randomness: there is no dictionary to try, so the only
 * job is to make a stolen row unreplayable. A password is the opposite — it is
 * low-entropy and drawn from a distribution an attacker already has — so the
 * hash has to be deliberately expensive to compute. Argon2id is the current
 * recommendation because it is hard to accelerate on a GPU (memory-hard, from
 * Argon2d) while resisting side-channel attacks on the memory access pattern
 * (from Argon2i).
 *
 * **The parameters are the library's defaults** — at the time of writing
 * m=19456 KiB, t=2, p=1, which is OWASP's recommended Argon2id setting. They
 * are deliberately not pinned here: they live inside the output as a PHC
 * string, so raising the cost later is a one-line change that keeps every
 * existing hash verifiable, and hardcoding today's numbers would only mean
 * finding them again in three places when that day comes.
 *
 * **Nothing here logs, and nothing here throws a password.** The plaintext is a
 * parameter and a local, never a message, never a field on an error, never part
 * of a thrown value. A password that reaches a log file is a password that
 * outlives the request, the session and usually the incident.
 */

/** The Argon2id PHC string to store in `users.password_hash`. */
export async function hashPassword(password: string): Promise<string> {
  return hash(password, { algorithm: ARGON2ID });
}

/**
 * Does `password` match `storedHash`?
 *
 * Returns `false` for every way of not matching, including the ways that are
 * not really about the password at all: a null hash (an account with no
 * password — the demo seed, the test factories, and later the emailed-link
 * users), an empty one, a corrupt one. Those are states a real database gets
 * into, and sign-in has to read them as a refusal rather than a 500, because a
 * route that crashes on some accounts and 401s on others has told the caller
 * which accounts are which.
 *
 * The verify call is in a `try` for the same reason. `@node-rs/argon2` throws
 * on a string it cannot parse as PHC, and letting that escape would make a
 * malformed hash distinguishable from a wrong password — a 500 against a 401.
 * The exception is swallowed rather than logged, because the only interesting
 * thing in scope at that point is the password.
 *
 * **The missing-hash path still does the work.** It hashes the supplied
 * password against a throwaway and discards the answer, so an account with no
 * password costs the same milliseconds as an account with one. Returning early
 * would be faster and would leak: the response time would say "this email
 * exists but has no password", which is a smaller oracle than the one the
 * sign-in route closes, but the same kind.
 */
export async function verifyPassword(
  storedHash: string | null | undefined,
  password: string,
): Promise<boolean> {
  if (!storedHash) {
    await burnTime(password);
    return false;
  }

  try {
    return await verify(storedHash, password);
  } catch {
    return false;
  }
}

/**
 * Spend roughly what a real verification spends, and learn nothing.
 *
 * A fixed decoy hash to verify against would be cheaper to write, but it would
 * be a constant in the source that every deployment shares. Hashing the
 * supplied password and throwing the result away costs the same Argon2id work
 * and keeps no secret to leak.
 */
async function burnTime(password: string): Promise<void> {
  try {
    await hashPassword(password);
  } catch {
    // Nothing to do and nothing to say: the caller is being refused either way.
  }
}
