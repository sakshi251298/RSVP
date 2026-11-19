import { inject, beforeEach, afterAll } from "vitest";
import { closeDb } from "@/db/client";
import { resetRateLimits } from "@/lib/rate-limit";
import { resetDb } from "./helpers/reset-db";

// Set before any test file's imports run, so the lazy pool in src/db/client.ts
// connects to this run's ephemeral schema.
process.env.DATABASE_URL = inject("dbUrl");
process.env.DB_SCHEMA = inject("dbSchema");

beforeEach(async () => {
  await resetDb();
  // The limiter's counters are process-global, so one test's traffic would
  // otherwise throttle the next.
  resetRateLimits();
  // Later tickets add here: setEmailSender(new FakeEmailSender()) — an
  // in-memory singleton that must not leak between tests.
});

afterAll(async () => {
  await closeDb();
});
