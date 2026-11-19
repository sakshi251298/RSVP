import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "./schema";

export type Db = ReturnType<typeof drizzle<typeof schema>>;

let pool: Pool | undefined;
let db: Db | undefined;

/**
 * The only place a connection pool is created, and it is lazy: nothing reads
 * DATABASE_URL at import time, so a test worker can point the app at its own
 * ephemeral schema before the first query.
 *
 * `options` passes a libpq startup option; under tests DB_SCHEMA names the
 * per-run schema and production leaves it unset.
 */
export function getDb(): Db {
  if (!db) {
    pool = new Pool({
      connectionString: process.env.DATABASE_URL,
      // Must be > 1: the concurrency test needs two real connections.
      max: 10,
      options: process.env.DB_SCHEMA
        ? `-c search_path=${process.env.DB_SCHEMA}`
        : undefined,
    });
    db = drizzle({ client: pool, schema });
  }
  return db;
}

export async function closeDb(): Promise<void> {
  await pool?.end();
  pool = undefined;
  db = undefined;
}
