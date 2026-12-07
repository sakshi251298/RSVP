import { describe, it, expect } from "vitest";
import { middleware, config } from "@/middleware";

/**
 * The token is in the URL of every invitation page — it has to be, it is the
 * link. So the one thing the browser must not do is hand that URL to a third
 * party, which is exactly what `Referer` does on every outbound click and every
 * image, font or script the page loads.
 *
 * `<meta name="referrer">` already said so, but a meta tag is advice the
 * document carries; a header is what a browser applies before the document is
 * parsed at all, and it covers subresources a meta tag may not.
 */
const headersFor = (path: string) =>
  middleware(new Request(`https://rsvp.example${path}`)).headers;

describe("the invitation page's headers", () => {
  it("sends no referrer at all, so the token cannot leak through one", () => {
    const headers = headersFor("/invite/SOME-LINK-TOKEN");
    expect(headers.get("referrer-policy")).toBe("no-referrer");
  });

  it("covers the host's dashboard too", () => {
    // The host's own guest list is a page about named people; it should not be
    // announcing where it was opened from either.
    expect(
      headersFor("/host/events/abc/dashboard").get("referrer-policy"),
    ).toBe("no-referrer");
  });

  it("covers the account directory too", () => {
    // A list of everyone with an account, and their addresses. Not for a
    // shared cache, a crawler, or a referrer.
    const headers = headersFor("/admin/accounts");
    expect(headers.get("referrer-policy")).toBe("no-referrer");
    expect(headers.get("cache-control")).toContain("no-store");
    expect(headers.get("x-robots-tag")).toContain("noindex");
  });

  it("is actually wired to the pages that carry tokens", () => {
    // Headers nothing runs for are no headers at all: the matcher is the half
    // of this that is easiest to get silently wrong.
    expect(config.matcher).toContain("/invite/:path*");
    expect(config.matcher).toContain("/host/:path*");
    expect(config.matcher).toContain("/admin/:path*");
    // KAN-17: the reset page's URL *is* the capability, and the capability is
    // "choose this account's password".
    expect(config.matcher).toContain("/reset-password/:path*");
  });

  it("covers the password reset page, whose URL sets a password", () => {
    // The same reason as `/invite`, with more at stake. A `Referer` header or a
    // shared cache entry hands this URL, and so the account, to someone else.
    const headers = headersFor("/reset-password/SOME-RESET-TOKEN");
    expect(headers.get("referrer-policy")).toBe("no-referrer");
    expect(headers.get("x-robots-tag")).toContain("noindex");
    expect(headers.get("cache-control")).toContain("no-store");
  });

  it("tells crawlers and intermediaries to keep the page to themselves", () => {
    const headers = headersFor("/invite/SOME-LINK-TOKEN");
    expect(headers.get("x-robots-tag")).toContain("noindex");
    // A page addressed by a credential must not be held in a shared cache.
    expect(headers.get("cache-control")).toContain("no-store");
  });
});
