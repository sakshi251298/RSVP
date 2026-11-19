/**
 * drizzle-kit writes foreign keys as
 *   REFERENCES "public"."users"("id")
 * even though it never qualifies the CREATE TABLE statements. That hardcoded
 * "public" defeats the whole test harness: migrations run against an ephemeral
 * schema via `search_path`, so the tables land in `t_xxxx` while every FK still
 * points at `public.users`, which does not exist there. The migration fails with
 * `relation "public.users" does not exist`.
 *
 * Stripping the qualifier makes FK targets resolve through `search_path`, which
 * is what the CREATE TABLE statements already do. In production `search_path` is
 * `public`, so the resulting DDL is identical to what drizzle-kit intended.
 *
 * This runs as part of `pnpm db:generate`, so a later ticket that generates a
 * migration gets the same treatment without having to know any of the above.
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const DRIZZLE_DIR = fileURLToPath(new URL("../drizzle", import.meta.url));
const QUALIFIER = /"public"\./g;

const files = (await readdir(DRIZZLE_DIR)).filter((f) => f.endsWith(".sql"));

let changed = 0;
for (const file of files) {
  const path = `${DRIZZLE_DIR}/${file}`;
  const before = await readFile(path, "utf8");
  const after = before.replace(QUALIFIER, "");
  if (after !== before) {
    await writeFile(path, after, "utf8");
    changed += 1;
    console.log(`unqualified schema references in ${file}`);
  }
}

console.log(
  changed === 0
    ? `no "public" qualifiers found in ${files.length} migration file(s)`
    : `rewrote ${changed} of ${files.length} migration file(s)`,
);
