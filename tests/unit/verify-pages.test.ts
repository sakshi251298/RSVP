import fs from "node:fs";
import path from "node:path";
import { describe, it, expect } from "vitest";

/**
 * The two verification screens, read as markup.
 *
 * `/verify/[token]` writes to the database, so it is exercised in
 * `tests/api/verify-page.test.ts` where there is one. This file is about the
 * things that are true of the files themselves and cost no database: that
 * neither page needs a browser to work, and that neither names a colour.
 */

const root = path.resolve(import.meta.dirname, "../../src");

/**
 * Every `src/` module reachable from `entry` by a static import.
 *
 * The same check `auth-pages.test.ts` makes, and here for the same reason:
 * `renderToStaticMarkup` renders a client component to identical markup and
 * emits no script tag, so "no `<script`" does not prove a page works with
 * scripting off. Reading the directives is the only check that sees a Radix
 * component dropped into one of these trees.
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
    // Relative imports inside the same route folder, which is how these pages
    // reach their own server actions.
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
  ["pending", "app/verify/page.tsx"],
  ["outcome", "app/verify/[token]/page.tsx"],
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

    expect(own).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(own).not.toMatch(/\b(rgb|hsl|oklch)a?\(/);
    expect(own).not.toMatch(
      /\b(?:bg|text|border)-(?:red|green|blue|slate|gray|zinc|amber|emerald)-\d{2,3}\b/,
    );
  });
});

describe("the pending page", () => {
  it("re-sends with a plain form posting to the server, not a fetch", () => {
    const source = fs.readFileSync(
      path.join(root, "app/verify/page.tsx"),
      "utf8",
    );

    // A `<form action={serverAction}>` with no `onSubmit`: it submits with the
    // bundle still in flight, or never arriving at all.
    expect(source).toContain("<form");
    expect(source).not.toContain("onSubmit");
    expect(source).not.toContain("fetch(");
  });

  it("does not put a verification link in the page", () => {
    // The link travels by mail or it proves nothing. A page that rendered it
    // would verify whoever is already looking at the screen.
    const source = fs.readFileSync(
      path.join(root, "app/verify/page.tsx"),
      "utf8",
    );
    const action = fs.readFileSync(
      path.join(root, "app/verify/actions.ts"),
      "utf8",
    );

    for (const file of [source, action]) {
      expect(file).not.toContain("issueVerification");
      expect(file).not.toContain("verificationTokenFor");
    }
  });
});
