import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import HomePage from "@/app/page";

/**
 * The page asks who is signed in so it can offer a way onward, which means it
 * reads the cookie jar — and that exists nowhere outside a server request. An
 * empty jar is the signed-out visitor, which is what these assertions describe.
 * `tests/unit/host-nav.test.ts` covers the signed-in half against a real
 * session row.
 */
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined }),
}));

/**
 * The home page is the one page KAN-19 restyles, so it needs a test that the
 * restyle cannot quietly break. These assertions are about what a visitor can
 * read, not about classes or markup — a second restyle should leave them
 * passing, a page that stops saying what the product is should not.
 */
describe("home page", async () => {
  const markup = renderToStaticMarkup(await HomePage());

  it("names the product in a heading", () => {
    expect(markup).toMatch(/<h1[^>]*>[\s\S]*RSVP[\s\S]*<\/h1>/);
  });

  it("says what the product does", () => {
    expect(markup).toContain("Family-aware event invitations");
  });

  it("styles itself from the design tokens, not from literal colours", () => {
    // The whole point of the ticket. A hex or rgb() literal in the markup
    // means someone bypassed `globals.css` and the palette is no longer in
    // one place.
    expect(markup).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(markup).not.toMatch(/\brgba?\(/);
  });
});
