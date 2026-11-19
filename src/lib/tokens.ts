import {
  randomBytes,
  createHash,
  createHmac,
  timingSafeEqual,
} from "node:crypto";
import { tokenSecret } from "@/lib/token-secret";
import type { TokenKind } from "@/lib/token-secret";

/**
 * Re-exported so every caller keeps importing tokens from one place. The
 * definitions live in `lib/token-secret`, which imports no crypto, because
 * `instrumentation.ts` has to read the secret at startup and is compiled for
 * the Edge runtime too — where `node:crypto` cannot be bundled at all.
 */
export { tokenSecret, resetTokenSecret } from "@/lib/token-secret";
export type { TokenKind } from "@/lib/token-secret";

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
