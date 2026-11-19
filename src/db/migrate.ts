import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { fileURLToPath } from "node:url";

const MIGRATIONS_FOLDER = fileURLToPath(
  new URL("../../drizzle", import.meta.url),
);

/**
 * Applies the committed migrations into `schema`, using a pool of its own that
 * is closed before returning.
 *
 * `migrationsSchema` is not optional in tests: the journal table defaults to a
 * shared `drizzle` schema, so a second run would see the migrations as already
 * applied and create no tables in its own schema.
 */
export async function applyMigrations({
  url,
  schema,
}: {
  url: string;
  schema: string;
}): Promise<void> {
  const pool = new Pool({
    connectionString: url,
    max: 1,
    options: `-c search_path=${schema}`,
  });
  try {
    await migrate(drizzle({ client: pool }), {
      migrationsFolder: MIGRATIONS_FOLDER,
      migrationsSchema: schema,
    });
  } finally {
    await pool.end();
  }
}
