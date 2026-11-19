/**
 * Where a link in an email points.
 *
 * An email cannot carry a relative path the way a page can, so the one place
 * the application needs an absolute origin is here. Configured by
 * `APP_BASE_URL`; the dev default matches `next dev`.
 */
export function appBaseUrl(): string {
  const configured = process.env.APP_BASE_URL?.trim();
  const base = configured && configured.length > 0 ? configured : "http://localhost:3000";
  return base.replace(/\/+$/, "");
}

/** An absolute link to a token-bearing page, e.g. `/invite/<token>`. */
export function appLink(path: string): string {
  return `${appBaseUrl()}${path.startsWith("/") ? path : `/${path}`}`;
}
