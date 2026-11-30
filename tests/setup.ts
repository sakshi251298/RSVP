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

/**
 * The suite models a deployment behind one reverse proxy, which is what the
 * `ip:` option on the request helper means: the address it sends is the one a
 * trusted proxy would have appended. Without this the default applies — 0 hops,
 * `x-forwarded-for` ignored, every caller in one bucket — and the tests that
 * prove the per-IP bucket is independent of the per-token bucket would be
 * testing nothing.
 *
 * Tests about `clientIp` itself set this per case and restore it.
 */
process.env.TRUSTED_PROXY_HOPS = "1";

beforeEach(async () => {
  await resetDb();
  outbox = new FakeEmailSender();
  setEmailSender(outbox);
  // The limiter's counters are process-global, so one test's traffic would
  // otherwise throttle the next.
  await resetRateLimits();
});

afterAll(async () => {
  await closeDb();
});
