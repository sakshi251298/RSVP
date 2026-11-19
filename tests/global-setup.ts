import { Client } from "pg";
import type { TestProject } from "vitest/node";
import { applyMigrations } from "../src/db/migrate";

declare module "vitest" {
  interface ProvidedContext {
    dbUrl: string;
    dbSchema: string;
  }
}

const DEFAULT_URL = "postgres://rsvp:rsvp@127.0.0.1:54329/rsvp";

/**
 * Once per `vitest run`: create a schema nobody else is using, migrate into it,
 * hand its name to the workers, and drop it on the way out.
 *
 * A schema rather than a database because the container is shared — several
 * implementers run their suites against the same Postgres at once. For the same
 * reason there is deliberately no "drop every t_* schema" sweep: it would delete
 * a colleague's live schema mid-run.
 */
export default async function setup(project: TestProject) {
  const url = process.env.TEST_DATABASE_URL ?? DEFAULT_URL;

  const admin = new Client({ connectionString: url });
  try {
    await admin.connect();
  } catch (cause) {
    throw new Error(
      `Postgres not reachable at ${url} — run \`pnpm db:up\` (Docker Desktop must be running).`,
      { cause },
    );
  }

  const schema = `t_${Date.now().toString(36)}${Math.random()
    .toString(36)
    .slice(2, 8)}`;

  await admin.query(`CREATE SCHEMA "${schema}"`);
  await applyMigrations({ url, schema });

  project.provide("dbUrl", url);
  project.provide("dbSchema", schema);

  return async () => {
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  };
}
