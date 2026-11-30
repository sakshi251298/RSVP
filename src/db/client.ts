import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "./schema";

export type Db = ReturnType<typeof drizzle<typeof schema>>;

/**
 * The handle inside a `db.transaction(...)` callback.
 *
 * Spelled as a projection of `Db` rather than imported from Drizzle's internals
 * so it cannot drift from whatever `transaction` actually hands over.
 */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Something that can run statements: the pool, or a transaction on it.
 *
 * A service that takes this rather than calling `getDb()` itself lets its
 * caller own the transaction boundary — which is the whole difference between
 * two writes that commit together and two that can commit half.
 */
export type Executor = Db | Tx;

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
