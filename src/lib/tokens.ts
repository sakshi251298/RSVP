import {
  randomBytes,
  createHash,
  createHmac,
  timingSafeEqual,
} from "node:crypto";

/**
 * Opaque, high-entropy credentials. 32 random bytes is far past guessable, and
 * base64url survives being pasted into a URL or an email.
 *
 * Only the SHA-256 hash is ever stored. A plain hash (no salt, no KDF) is right
 * here and wrong for passwords: these tokens are already full-entropy random, so
 * there is no dictionary to attack, and lookups need to be a single indexed
 * query by hash.
 */
export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * The kinds of capability link this app issues. Part of the HMAC message, so a
 * token minted for one kind can never be replayed as another even if two rows
 * somehow shared an id.
 */
export type TokenKind = "invitation" | "rsvp" | "event-general";

/**
 * Fixed, well-known, and therefore worthless as a secret — which is the point.
 * Dev and test need determinism across process restarts; production must not be
 * allowed to run on a value that is printed in this file.
 */
const DEV_TOKEN_SECRET = "dev-insecure-token-secret";

let cachedSecret: string | undefined;

/**
 * Read lazily, never at import time: the test harness and Next both set the
 * environment after modules load, and a module-level read would freeze whatever
 * happened to be there first.
 */
export function tokenSecret(): string {
  if (cachedSecret !== undefined) return cachedSecret;

  const fromEnv = process.env.TOKEN_SECRET;
  if (fromEnv && fromEnv.length > 0) {
    cachedSecret = fromEnv;
    return cachedSecret;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "TOKEN_SECRET is not set. Every invitation, RSVP and general event link " +
        "is derived from it: without it the server can neither issue nor verify " +
        "a link, and setting one later invalidates every link already issued.",
    );
  }

  cachedSecret = DEV_TOKEN_SECRET;
  return cachedSecret;
}

/** Test-only escape hatch: forget a secret read earlier in this process. */
export function resetTokenSecret(): void {
  cachedSecret = undefined;
}

/**
 * The capability token for a row, recomputed on demand rather than stored.
 *
 * The previous ticket stored these in plaintext so a host could copy a link
 * twice. The need was real — hash-only storage forces a rotation on every copy
 * and breaks links already in circulation — but plaintext at rest means a
 * database dump is a set of working links into every household's RSVP. Deriving
 * gets both: the token is reproducible from (kind, id, version) by anyone
 * holding TOKEN_SECRET, and a dump without the secret yields nothing usable.
 *
 *   - **Regenerable** — the host copies the link as often as they like.
 *   - **Rotatable** — bump `version`, recompute, the old token stops matching.
 *   - **Revocable** — `revoked_at` is checked on lookup and is untouched here.
 *
 * The id is in the HMAC *message*, never in the token: the output is a digest,
 * so no row id, secret or personal data is recoverable from the token. Lookup is
 * unchanged — hash the incoming token, match the `*_token_hash` column, which is
 * still the unique index.
 */
export function deriveToken(
  kind: TokenKind,
  id: string,
  version: number,
): string {
  return createHmac("sha256", tokenSecret())
    .update(`${kind}:${id}:${version}`)
    .digest("base64url");
}

/** Constant-time compare for two hex digests of equal length. */
export function hashesEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Reads `Authorization: Bearer <token>`; returns null when absent or malformed. */
export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const [scheme, ...rest] = header.trim().split(/\s+/);
  if (scheme.toLowerCase() !== "bearer") return null;
  const token = rest.join("");
  return token.length > 0 ? token : null;
}
