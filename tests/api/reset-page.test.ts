import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import ResetPasswordPage from "@/app/reset-password/[token]/page";
import { getDb } from "@/db/client";
import { users } from "@/db/schema";
import {
  RESET_TTL_MS,
  completePasswordReset,
  issuePasswordReset,
} from "@/services/password-reset";
import { auditMarkup, describeViolations } from "../helpers/axe";
import { createUser } from "../helpers/factories";

/**
 * The page at the end of a reset link.
 *
 * Two jobs, and both of them are claims about the database rather than about
 * markup, which is why this file is here rather than in `tests/unit`:
 *
 *   - it shows the right one of four outcomes, each explaining itself rather
 *     than failing blankly; and
 *   - **looking at it does not spend the link**, which is the thing a mail
 *     client's link prefetch would otherwise break for everybody.
 */

type Search = Record<string, string | string[] | undefined>;

async function page(token: string, search: Search = {}): Promise<string> {
  return renderToStaticMarkup(
    await ResetPasswordPage({
      params: Promise.resolve({ token }),
      searchParams: Promise.resolve(search),
    }),
  );
}

async function row(userId: string) {
  const [found] = await getDb().select().from(users).where(eq(users.id, userId));
  return found;
}

describe("the reset-password page", () => {
  it("offers the form for a live link, posting to that link's endpoint", async () => {
    const user = await createUser();
    const token = await issuePasswordReset(user.id);

    const html = await page(token);

    expect(html).toContain('name="password"');
    expect(html).toContain('type="password"');
    expect(html).toContain(
      `action="/api/v1/auth/password-reset/${encodeURIComponent(token)}"`,
    );
  });

  /**
   * The prefetch guarantee.
   *
   * Mail clients and link scanners fetch the URLs in a message before anybody
   * clicks them. `/verify/[token]` can afford to act on GET because following
   * the link *is* the whole action there. Here it is only the first half — the
   * person still has to choose a password — so a GET that consumed the token
   * would destroy every reset link in transit, and the failure would look like
   * "reset is broken" rather than like a design mistake.
   */
  it("does not spend the link by being looked at", async () => {
    const user = await createUser();
    const token = await issuePasswordReset(user.id);
    const before = await row(user.id);

    // Three fetches, as a scanner, the person, and the person pressing back.
    await page(token);
    await page(token);
    await page(token);

    const after = await row(user.id);
    expect(after.passwordResetUsedAt).toBeNull();
    expect(after.passwordResetTokenVersion).toBe(
      before.passwordResetTokenVersion,
    );
    expect(after.passwordHash).toBe(before.passwordHash);
    // And the link still works afterwards, which is the point.
    expect(
      (await completePasswordReset(token, "a-brand-new-long-password")).ok,
    ).toBe(true);
  });

  it("explains a spent link, and says the account is not still open elsewhere", async () => {
    const user = await createUser();
    const token = await issuePasswordReset(user.id);
    await completePasswordReset(token, "a-brand-new-long-password");

    const html = (await page(token)).toLowerCase();

    expect(html).toContain("been used");
    expect(html).not.toContain('name="password"');
    // The reassurance that matters to somebody who did not do this: using a
    // link signs every device out, so nobody is left signed in.
    expect(html).toContain("signs out every device");
  });

  it("explains an expired link and offers a fresh one", async () => {
    const user = await createUser();
    const stale = await issuePasswordReset(
      user.id,
      new Date(Date.now() - RESET_TTL_MS - 60_000),
    );

    const html = await page(stale);

    expect(html.toLowerCase()).toContain("expired");
    expect(html.toLowerCase()).toContain("one hour");
    // The way out is on the page, not left to the person to guess.
    expect(html).toContain('href="/reset-password"');
    expect(html).not.toContain('name="password"');
  });

  it("explains a link that matches nothing without naming an account", async () => {
    const html = await page("not-a-real-token-at-all");

    expect(html.toLowerCase()).toContain("opens nothing");
    expect(html).toContain('href="/reset-password"');
    expect(html).not.toContain('name="password"');
  });

  it("shows no address and no account on any outcome", async () => {
    const user = await createUser({ email: "private@example.test" });
    const live = await issuePasswordReset(user.id);
    const spent = await issuePasswordReset(user.id);
    await completePasswordReset(spent, "a-brand-new-long-password");

    for (const token of [live, spent, "nonsense"]) {
      const html = await page(token);
      // None of these pages has any use for the address, and an address on a
      // page is an address in a screenshot and in browser history.
      expect(html).not.toContain("private@example.test");
      expect(html).not.toContain(user.id);
    }
  });

  it("does not put the token anywhere but the form's action", async () => {
    const user = await createUser();
    const token = await issuePasswordReset(user.id);

    const html = await page(token);
    const occurrences = html.split(encodeURIComponent(token)).length - 1;

    // Once, in the action. The token is already in the URL; echoing it into
    // visible text or a hidden field only adds places to read it out of.
    expect(occurrences).toBe(1);
  });

  /**
   * The automated WCAG 2.2 AA audit, over this page's four states.
   *
   * Every state of a page is a different document, so every state is audited
   * separately — a page that is clean with the form open and broken once the
   * refusal appears is a broken page, because the refusal is the state somebody
   * is in when they need the page most.
   *
   * It is here rather than in `tests/unit/a11y-audit.test.ts` because three of
   * these four states need a row in the database to exist at all. What the
   * audit can and cannot see is on `helpers/axe`: markup yes, contrast and
   * focus no.
   */
  describe("meets WCAG 2.2 AA (automated)", () => {
    it.each([
      ["form open", async () => page(await issuePasswordReset((await createUser()).id))],
      [
        "short password refused",
        async () =>
          page(await issuePasswordReset((await createUser()).id), { error: "weak" }),
      ],
      ["link expired", async () =>
        page(
          await issuePasswordReset(
            (await createUser()).id,
            new Date(Date.now() - RESET_TTL_MS - 60_000),
          ),
        )],
      ["link opens nothing", async () => page("not-a-real-token-at-all")],
    ])("is clean with the %s", async (name, render) => {
      const violations = await auditMarkup(await render());
      expect(
        violations.length,
        violations.length === 0
          ? ""
          : `reset page (${name}) has ${violations.length} WCAG 2.2 AA violation(s):\n${describeViolations(violations)}`,
      ).toBe(0);
    });

    it("is clean with a spent link", async () => {
      const user = await createUser();
      const token = await issuePasswordReset(user.id);
      await completePasswordReset(token, "a-brand-new-long-password");

      const violations = await auditMarkup(await page(token));
      expect(
        violations.length,
        describeViolations(violations),
      ).toBe(0);
    });
  });

  it("complains about a short password without spending the link", async () => {
    const user = await createUser();
    const token = await issuePasswordReset(user.id);

    const html = await page(token, { error: "weak" });

    expect(html).toContain('role="alert"');
    expect(html.toLowerCase()).toContain("too short");
    // Still a form to try again in — that is the whole reason the service
    // refuses a weak password before it spends the token.
    expect(html).toContain('name="password"');
    expect((await row(user.id)).passwordResetUsedAt).toBeNull();
  });
});
