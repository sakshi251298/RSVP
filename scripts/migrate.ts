/**
 * Applies committed migrations to a real database. Used for local dev
 * (`pnpm db:migrate`) and by CI; the test harness calls `applyMigrations`
 * directly against its per-run schema.
 */
import { applyMigrations } from "../src/db/migrate";

const url =
  process.env.DATABASE_URL ?? "postgres://rsvp:rsvp@127.0.0.1:54329/rsvp";
const schema = process.env.DB_SCHEMA ?? "public";

await applyMigrations({ url, schema });
console.log(`migrations applied to schema "${schema}"`);
