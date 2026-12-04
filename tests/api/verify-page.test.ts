import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import VerifyPage from "@/app/verify/[token]/page";
import {
  VERIFICATION_TTL_MS,
  issueVerification,
} from "@/services/email-verification";
import { createUser } from "../helpers/factories";

/**
 * The page at the end of the link.
 *
 * Its whole job is the last acceptance criterion: an expired or already-used
 * link explains itself rather than failing blankly. So these assertions are
 * about the words — four distinguishable outcomes, each one saying what
 * happened and what to do next — and about the one thing that must not appear,
 * which is anybody's email address.
 */

/** Rendering an async server component: await the element it resolves to. */
async function page(token: string): Promise<string> {
  return renderToStaticMarkup(
    await VerifyPage({ params: Promise.resolve({ token }) }),
  );
}

describe("the verification outcome page", () => {
  it("confirms a good link, and says what is now possible", async () => {
    const user = await createUser({ verified: false });
    const html = (await page(await issueVerification(user.id))).toLowerCase();

    expect(html).toContain("confirmed");
    // The point of verifying, named: the person can now reach other people.
    expect(html).toContain("invite");
  });

  it("explains an already-used link instead of refusing blankly", async () => {
    const user = await createUser({ verified: false });
    const token = await issueVerification(user.id);
    await page(token);

    const again = (await page(token)).toLowerCase();

    expect(again).toContain("already");
    // Not a bare failure, and not a lie that it worked this time either.
    expect(again).not.toContain("something went wrong");
  });

  it("explains an expired link and offers a fresh one", async () => {
    const user = await createUser({ verified: false });
    const stale = await issueVerification(
      user.id,
      new Date(Date.now() - VERIFICATION_TTL_MS - 60_000),
    );

    const html = await page(stale);

    expect(html.toLowerCase()).toContain("expired");
    // The way out is on the page, not left to the person to guess.
    expect(html).toContain('href="/verify"');
  });

  it("explains a link that opens nothing", async () => {
    const html = (await page("a-token-nobody-ever-held")).toLowerCase();

    expect(html).toContain("link");
    expect(html).toContain("/verify");
  });

  it("never prints the account's email address", async () => {
    // The link arrives by mail, so the address is not a secret from its
    // holder — but a verification page sits in browser history and in the
    // referrer of whatever is clicked next, and it has no need of it.
    const user = await createUser({ verified: false });
    const html = await page(await issueVerification(user.id));

    expect(html).not.toContain(user.email);
  });

  it("never prints the token back into the page", async () => {
    const user = await createUser({ verified: false });
    const token = await issueVerification(user.id);

    expect(await page(token)).not.toContain(token);
  });

  it("asks not to be indexed or to leak a referrer", async () => {
    // A verification URL in a search index or a referrer header is a link
    // somebody else can follow.
    const { metadata } = await import("@/app/verify/[token]/page");
    expect(metadata.robots).toMatchObject({ index: false, follow: false });
    expect(metadata.referrer).toBe("no-referrer");
  });
});
