import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import SignInPage from "@/app/signin/page";
import SignUpPage from "@/app/signup/page";
import { MIN_PASSWORD_LENGTH } from "@/services/auth";

/**
 * The two pages a person actually uses. Server components, so they render to
 * markup and can be read without a browser.
 *
 * The assertions are about what the markup *does* — where the form posts, that
 * the password field is a password field, that nothing is echoed back — not
 * about how it looks. These pages are now built on the design system (KAN-21),
 * and not one assertion below changed when they were; that is the point of
 * having written them this way.
 */
type Search = Record<string, string | string[] | undefined>;

const signIn = async (search: Search = {}) =>
  renderToStaticMarkup(
    await SignInPage({ searchParams: Promise.resolve(search) }),
  );

const signUp = async (search: Search = {}) =>
  renderToStaticMarkup(
    await SignUpPage({ searchParams: Promise.resolve(search) }),
  );

/**
 * Just the refusal the person is shown, not the whole page.
 *
 * The page also holds a standing "No account yet? Create one" link, which is
 * an affordance and not a statement about the address anybody typed. Asserting
 * over the whole document conflates the two and fails on the wrong thing.
 */
function alertText(html: string): string {
  const match = /<p role="alert">([^<]*)<\/p>/.exec(html);
  expect(match).toBeTruthy();
  return match![1].toLowerCase();
}

/**
 * Every `src/` module reachable from `entry` by a static import, `entry`
 * included.
 *
 * This exists because `renderToStaticMarkup` cannot tell a server component
 * from a client one — it renders both to the same markup and emits no script
 * tag either way. So "no `<script`" does not actually prove these pages work
 * with scripting off; a Radix `Label` or a `Select` dropped in here would sail
 * past it and then quietly submit nothing in a browser with JavaScript
 * disabled. Reading the directives is the only check that sees it.
 */
function reachableSources(entry: string): string[] {
  const root = path.resolve(import.meta.dirname, "../../src");
  const seen = new Set<string>();
  const sources: string[] = [];

  const resolve = (specifier: string): string | null => {
    const base = specifier.startsWith("@/")
      ? path.join(root, specifier.slice(2))
      : null;
    if (base === null) return null; // a package, not ours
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
  };

  visit(path.join(root, entry));
  return sources;
}

describe.each([
  ["signin", "app/signin/page.tsx"],
  ["signup", "app/signup/page.tsx"],
])("the %s page's component tree", (_name, entry) => {
  it("contains no client component, so it renders with scripting off", () => {
    const offenders = reachableSources(entry)
      .filter((source) => /^[^\n]*\n\s*["']use client["']/.test(source))
      .map((source) => source.split("\n")[0]);

    // If this fails, something in the tree needs the browser to work. The
    // design system's `Label` is the likely culprit: it is Radix-based and
    // carries the directive. Use a plain `<label>` with the same token classes.
    expect(offenders).toEqual([]);
  });
});

describe("the sign-in page", () => {
  it("posts email and password to the sign-in endpoint", async () => {
    const html = await signIn();

    expect(html).toContain('method="post"');
    expect(html).toContain('action="/api/v1/auth/signin"');
    expect(html).toContain('name="email"');
    expect(html).toContain('name="password"');
    // Not `type="text"`: the password must not be on screen, and the browser
    // must not offer to remember it as an ordinary field.
    expect(html).toContain('type="password"');
    expect(html.toLowerCase()).toContain('="current-password"');
  });

  it("works without JavaScript", async () => {
    // A plain form, so there is no fetch to fail and no client-side state the
    // password has to sit in. If this page ever needs a script to submit, the
    // password gains a place to leak from.
    const html = await signIn();
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onsubmit");
  });

  it("carries a same-site destination through in a hidden field", async () => {
    const html = await signIn({ next: "/host/events/abc/dashboard" });
    expect(html).toContain('value="/host/events/abc/dashboard"');
  });

  it("refuses to carry an off-site destination", async () => {
    for (const next of ["//evil.test", "https://evil.test/", "/\\evil.test"]) {
      const html = await signIn({ next });
      expect(html).not.toContain("evil.test");
      expect(html).toContain('value="/"');
    }
  });

  it("says the same thing for every way of failing", async () => {
    // The route has exactly one 401. The page in front of it must not undo
    // that by rendering a kinder message for one of the cases — "no account
    // with that email" here would be the oracle, just drawn in HTML.
    const text = alertText(await signIn({ error: "invalid" }));

    expect(text).toContain("not correct");
    for (const tell of [
      "no account",
      "does not exist",
      "not found",
      "unknown email",
      "wrong password",
      "incorrect password",
      "no such",
    ]) {
      expect(text).not.toContain(tell);
    }
  });

  it("explains a rate-limited refusal without naming the account", async () => {
    const text = alertText(await signIn({ error: "rate_limited" }));

    expect(text).toContain("too many");
    // Not "too many attempts on this account", which would confirm the
    // account is there to be attempted.
    expect(text).not.toContain("account");
  });

  it("never echoes a submitted email or password back into the page", async () => {
    // A bounced-back form that helpfully re-fills the fields puts the
    // credentials into a page reachable with the browser's back button.
    const html = await signIn({
      error: "invalid",
      email: "someone@example.test",
      password: "hunter2-hunter2",
    });

    expect(html).not.toContain("someone@example.test");
    expect(html).not.toContain("hunter2");
  });

  it("offers a way to the signup page", async () => {
    expect(await signIn()).toContain('href="/signup"');
  });
});

describe("the signup page", () => {
  it("posts to the signup endpoint and asks for a new password", async () => {
    const html = await signUp();

    expect(html).toContain('action="/api/v1/auth/signup"');
    expect(html).toContain('type="password"');
    // `new-password`, so a manager offers to generate one instead of filling
    // in the password this person uses elsewhere.
    expect(html.toLowerCase()).toContain('="new-password"');
  });

  it("tells the person the length required, in the browser and in words", async () => {
    const html = await signUp();

    expect(html.toLowerCase()).toContain(`minlength="${MIN_PASSWORD_LENGTH}"`);
    expect(html).toContain(String(MIN_PASSWORD_LENGTH));
    // No composition rules to announce, because there are none — see
    // MIN_PASSWORD_LENGTH.
    expect(html.toLowerCase()).not.toContain("special character");
  });

  it("says plainly that the email is taken, which only signup may say", async () => {
    expect(alertText(await signUp({ error: "taken" }))).toContain(
      "already exists",
    );
  });

  it("offers a way to the sign-in page", async () => {
    expect(await signUp()).toContain('href="/signin"');
  });

  it("works without JavaScript, like sign-in", async () => {
    const html = await signUp();
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onsubmit");
  });
});
