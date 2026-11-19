import { inject, beforeEach, afterAll } from "vitest";
import { closeDb } from "@/db/client";
import { resetDb } from "./helpers/reset-db";

// Set before any test file's imports run, so the lazy pool in src/db/client.ts
// connects to this run's ephemeral schema.
process.env.DATABASE_URL = inject("dbUrl");
process.env.DB_SCHEMA = inject("dbSchema");

beforeEach(async () => {
  await resetDb();
  // Later tickets add here: setEmailSender(new FakeEmailSender()) and
  // resetRateLimits(). Both are in-memory singletons that must not leak
  // between tests.
});

afterAll(async () => {
  await closeDb();
});
