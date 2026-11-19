import { randomBytes, createHash, timingSafeEqual } from "node:crypto";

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
