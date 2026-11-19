import { inject, beforeEach, afterAll } from "vitest";
import { closeDb } from "@/db/client";
import { setEmailSender } from "@/email";
import { FakeEmailSender } from "@/email/fake";
import { resetRateLimits } from "@/lib/rate-limit";
import { resetDb } from "./helpers/reset-db";

/**
 * The outbox for the test currently running. Replaced before each test, so one
 * test never reads another's messages. The email port is the only thing in this
 * suite that is faked — everything else is the real database and the real
 * handlers.
 */
export let outbox = new FakeEmailSender();

// Set before any test file's imports run, so the lazy pool in src/db/client.ts
// connects to this run's ephemeral schema.
process.env.DATABASE_URL = inject("dbUrl");
process.env.DB_SCHEMA = inject("dbSchema");

beforeEach(async () => {
  await resetDb();
  outbox = new FakeEmailSender();
  setEmailSender(outbox);
  // The limiter's counters are process-global, so one test's traffic would
  // otherwise throttle the next.
  resetRateLimits();
});

afterAll(async () => {
  await closeDb();
});
