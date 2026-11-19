import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import { json, error } from "@/lib/http";

export const dynamic = "force-dynamic";

/**
 * The trivial endpoint that proves the harness: it touches the real database, so
 * a green test here means route handler, pool, ephemeral schema and migrations
 * all line up.
 */
export async function GET(): Promise<Response> {
  try {
    await getDb().execute(sql`select 1`);
  } catch {
    return error(503, "DATABASE_UNAVAILABLE", "Database is not reachable.");
  }
  return json({ status: "ok", database: "ok" });
}
