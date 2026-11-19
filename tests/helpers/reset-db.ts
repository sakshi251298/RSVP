import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";

let tables: string[] | undefined;

/**
 * Empties every table in this run's schema. Tables are discovered rather than
 * listed, so a later ticket that adds one does not have to remember to come
 * back here. The drizzle journal table is excluded: truncating it would make the
 * next migrate() re-run the baseline.
 */
export async function resetDb(): Promise<void> {
  const db = getDb();

  if (!tables) {
    const found = await db.execute<{ table_name: string }>(sql`
      select table_name
        from information_schema.tables
       where table_schema = current_schema()
         and table_type = 'BASE TABLE'
         and table_name not like '__drizzle%'
    `);
    tables = found.rows.map((r) => r.table_name);
  }

  if (tables.length === 0) return;

  const list = tables.map((t) => `"${t}"`).join(", ");
  await db.execute(sql.raw(`TRUNCATE ${list} RESTART IDENTITY CASCADE`));
}
