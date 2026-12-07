import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import RequestResetPage from "@/app/reset-password/page";
import SignInPage from "@/app/signin/page";
import { MIN_PASSWORD_LENGTH } from "@/services/auth";
import { auditMarkup, describeViolations } from "../helpers/axe";

/**
 * The reset screens, read as markup.
 *
 * `/reset-password/[token]` reads the database to decide which of four things
 * to say, so it is exercised in `tests/api/reset-page.test.ts` where there is
 * one. This file is about what costs no database: the request form, the link on
 * the sign-in page, and the two rules every page in this app is born with —
 * that it works with scripting off, and that it names no colour.
 */

type Search = Record<string, string | string[] | undefined>;

const requestReset = async (search: Search = {}) =>
  renderToStaticMarkup(
    await RequestResetPage({ searchParams: Promise.resolve(search) }),
  );

const signIn = async (search: Search = {}) =>
  renderToStaticMarkup(
    await SignInPage({ searchParams: Promise.resolve(search) }),
  );

const root = path.resolve(import.meta.dirname, "../../src");

/**
 * Every `src/` module reachable from `entry` by a static import.
 *
 * The same check `auth-pages.test.ts` and `verify-pages.test.ts` make, here for
 * the same reason: `renderToStaticMarkup` renders a client component to
 * identical markup and emits no script tag, so "no `<script`" does not prove a
 * page works with scripting off. Reading the directives is the only check that
 * sees a Radix component dropped into one of these trees.
 */
function reachableSources(entry: string): string[] {
  const seen = new Set<string>();
  const sources: string[] = [];

  const resolve = (specifier: string): string | null => {
    if (!specifier.startsWith("@/")) return null; // a package, not ours
    const base = path.join(root, specifier.slice(2));
    for (const candidate of [`${base}.tsx`, `${base}.ts`]) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return null;
  };

  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const source = fs.readFileSync(file, "utf8");
    sources.push(`${path.relative(root, file)}\n${source}`);
    for (const match of source.matchAll(/from\s+"(@\/[^"]+)"/g)) {
      const next = resolve(match[1]);
      if (next) visit(next);
    }
    for (const match of source.matchAll(/from\s+"(\.[^"]+)"/g)) {
      const base = path.join(path.dirname(file), match[1]);
      for (const candidate of [`${base}.tsx`, `${base}.ts`]) {
        if (fs.existsSync(candidate)) visit(candidate);
      }
    }
  };

  visit(path.join(root, entry));
  return sources;
}

describe.each([
  ["request", "app/reset-password/page.tsx"],
  ["set-a-new-password", "app/reset-password/[token]/page.tsx"],
])("the %s page's component tree", (_name, entry) => {
  it("contains no client component, so it renders with scripting off", () => {
    const offenders = reachableSources(entry)
      .filter((source) => {
        const body = source.split("\n").slice(1).join("\n");
        // A server action file carries "use server", which is the opposite of
        // the problem; only "use client" means a browser is required.
        return /^\s*["']use client["']/.test(body);
      })
      .map((source) => source.split("\n")[0]);

    expect(offenders).toEqual([]);
  });

  it("names no colour: every one comes from a token", () => {
    // `globals.css` is the only file in this app allowed to hold a literal.
    const own = fs.readFileSync(path.join(root, entry), "utf8");
    const literals = [
      /#[0-9a-fA-F]{3,8}\b/,
      /\brgba?\(/,
      /\bhsla?\(/,
      /\boklch\(/,
      // Tailwind's own palette, which is a colour named just as plainly.
      /\b(?:bg|text|border|ring)-(?:red|green|blue|slate|gray|zinc|amber|yellow|emerald|indigo|violet|rose|teal|orange)-\d{2,3}\b/,
    ];
    for (const pattern of literals) {
      expect(own, `${entry} names a colour: ${pattern}`).not.toMatch(pattern);
    }
  });
});

describe("the page that asks for a reset link", () => {
  it("posts an email address to the reset endpoint", async () => {
    const html = await requestReset();

    expect(html).toContain('method="post"');
    expect(html).toContain('action="/api/v1/auth/password-reset"');
    expect(html).toContain('name="email"');
    expect(html).toContain('type="email"');
  });

  it("asks for no password, because the person has not got one", async () => {
    const html = await requestReset();

    expect(html).not.toContain('type="password"');
    expect(html).not.toContain('name="password"');
  });

  it("works without JavaScript", async () => {
    const html = await requestReset();
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onsubmit");
  });

  /**
   * The oracle, drawn in HTML.
   *
   * The route answers identically for a registered and an unregistered
   * address; the page in front of it must not undo that by saying "a link is on
   * its way" to one and "we have no account for that" to the other. There is
   * one confirmation and it is phrased as a conditional, which is both the only
   * wording true for both callers and — as it happens — the wording that tells
   * an honest person what to do next.
   */
  it("confirms a request without saying whether the address has an account", async () => {
    const html = await requestReset({ sent: "1" });
    const text = html.toLowerCase();

    expect(text).toContain("if that address has an account");
    for (const tell of [
      "no account",
      "does not exist",
      "not found",
      "unknown address",
      "no such",
      "unregistered",
      "we could not find",
      "sign up",
    ]) {
      expect(text).not.toContain(tell);
    }
  });

  it("explains a throttled request without naming the account", async () => {
    const html = await requestReset({ sent: "rate_limited" });
    const text = html.toLowerCase();

    expect(text).toContain("too many");
    // "Too many requests for this account" would confirm there is one.
    expect(text).not.toContain("account for");
  });

  it("never echoes a submitted address back into the page", async () => {
    // A bounced-back form that helpfully re-fills the field puts the address
    // into a page reachable with the browser's back button on a shared machine.
    const html = await requestReset({
      sent: "1",
      email: "someone@example.test",
    });

    expect(html).not.toContain("someone@example.test");
  });

  it("offers the way back to signing in", async () => {
    expect(await requestReset()).toContain('href="/signin"');
  });

  it("says how long the link lasts, so an expired one is not a surprise", async () => {
    expect((await requestReset()).toLowerCase()).toContain("hour");
  });
});

/**
 * The automated WCAG 2.2 AA audit, over the states of the pages that need no
 * database. The token page's four states are in `tests/api/reset-page.test.ts`,
 * where there is one.
 *
 * Each state is a separate document and so a separate audit: a page that is
 * clean when empty and broken once the confirmation or the refusal appears is a
 * broken page.
 */
describe("the reset screens meet WCAG 2.2 AA (automated)", () => {
  it.each([
    ["request form, untouched", {}],
    ["request confirmed", { sent: "1" }],
    ["request throttled", { sent: "rate_limited" }],
  ])("is clean on the %s", async (name, search) => {
    const violations = await auditMarkup(await requestReset(search));
    expect(
      violations.length,
      violations.length === 0
        ? ""
        : `${name} has ${violations.length} violation(s):\n${describeViolations(violations)}`,
    ).toBe(0);
  });

  it.each([
    ["sign-in with the forgotten-password link", {}],
    ["sign-in after a reset", { reset: "1" }],
    ["sign-in after a refusal", { error: "invalid" }],
  ])("is clean on %s", async (name, search) => {
    // The link and the notice are new markup on a page KAN-38 was kept off, so
    // the page's accessibility is this ticket's to keep.
    const violations = await auditMarkup(await signIn(search));
    expect(
      violations.length,
      violations.length === 0
        ? ""
        : `${name} has ${violations.length} violation(s):\n${describeViolations(violations)}`,
    ).toBe(0);
  });
});

describe("the sign-in page", () => {
  it("offers a way to the reset form", async () => {
    // The whole feature is unreachable without this link, which is why
    // KAN-38's accessibility pass was kept off these two pages this wave.
    expect(await signIn()).toContain('href="/reset-password"');
  });

  it("keeps the forgotten-password link out of the way of the error message", async () => {
    // The link is a standing affordance, not a statement about anybody's
    // address, so it must not end up inside the `role="alert"` a bounced-back
    // person hears first.
    const html = await signIn({ error: "invalid" });
    const alert = /<p role="alert">([^<]*)<\/p>/.exec(html);
    expect(alert).toBeTruthy();
    expect(alert![1].toLowerCase()).not.toContain("forgot");
  });

  it("says a password was changed, when one has just been", async () => {
    const html = await signIn({ reset: "1" });
    const text = html.toLowerCase();

    expect(text).toContain("password");
    // The person has just been signed out everywhere, which is surprising if
    // nobody says so.
    expect(text).toContain("signed out");
    // And no address in the page: the reset route sent none.
    expect(html).not.toContain("@example");
  });

  it("still works without JavaScript with the link added", async () => {
    const html = await signIn();
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onsubmit");
  });
});

describe("the password rule is stated once", () => {
  it("is the same minimum signup asks for", async () => {
    // Two different minimums — one on signup, one on reset — is a person
    // choosing a password the other form would refuse.
    const source = fs.readFileSync(
      path.join(root, "app/reset-password/[token]/page.tsx"),
      "utf8",
    );
    expect(source).toContain("MIN_PASSWORD_LENGTH");
    expect(source).not.toMatch(/minLength=\{\d+\}/);
    expect(MIN_PASSWORD_LENGTH).toBe(12);
  });
});
