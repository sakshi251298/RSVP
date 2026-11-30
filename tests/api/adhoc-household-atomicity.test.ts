import { describe, it, expect, afterEach } from "vitest";
import { sql, eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { families, invitations, rsvps, rsvpTokens } from "@/db/schema";
import { submitRsvp } from "@/services/submit-rsvp";
import { deriveToken } from "@/lib/tokens";
import { createUser, createEvent } from "../helpers/factories";

/**
 * An ad-hoc household and the answer that caused it are one write, or neither.
 *
 * `createAdHocHousehold` used to run in its own committed transaction *before*
 * the separate transaction holding the upsert. If the upsert failed, the
 * families + invitations + rsvp_tokens rows stayed committed with no RSVP
 * against them — and because a guest who gets an error retries, every retry
 * added another phantom household to the host's dashboard. The host's invited
 * count climbed and their response rate fell, with nobody new having arrived.
 *
 * The failure is injected with a CHECK constraint rather than a stub, because
 * the thing under test is the transaction boundary itself: a constraint
 * violation mid-transaction is exactly the class of failure that orphaned the
 * rows, and a stub would prove nothing about where Postgres draws the line.
 */

const BOOM = "BOOM";

async function failUpsertsWith(message: string): Promise<void> {
  await getDb().execute(
    sql.raw(
      `ALTER TABLE "rsvps" ADD CONSTRAINT rsvps_test_boom
         CHECK (message IS NULL OR message <> '${message}')`,
    ),
  );
}

afterEach(async () => {
  await getDb().execute(
    sql.raw(`ALTER TABLE "rsvps" DROP CONSTRAINT IF EXISTS rsvps_test_boom`),
  );
});

async function generalLinkFor(hostId: string) {
  const event = await createEvent(hostId);
  return {
    event,
    token: deriveToken(
      "event-general",
      event.id,
      event.generalLinkTokenVersion,
    ),
  };
}

async function countsFor(eventId: string) {
  const db = getDb();
  const [adHoc, invited, answers, tokens] = await Promise.all([
    db.select({ id: families.id }).from(families).where(eq(families.isAdHoc, true)),
    db.select({ id: invitations.id }).from(invitations).where(eq(invitations.eventId, eventId)),
    db.select({ id: rsvps.id }).from(rsvps).where(eq(rsvps.eventId, eventId)),
    db.select({ id: rsvpTokens.id }).from(rsvpTokens),
  ]);
  return {
    adHocHouseholds: adHoc.length,
    invitations: invited.length,
    rsvps: answers.length,
    responseTokens: tokens.length,
  };
}

describe("a failed general-link answer leaves no ad-hoc household behind", () => {
  it("rolls the household back when the RSVP write fails", async () => {
    const host = await createUser();
    const { event, token } = await generalLinkFor(host.id);
    await failUpsertsWith(BOOM);

    await expect(
      submitRsvp({
        token,
        status: "YES",
        partySize: 2,
        message: BOOM,
        attendeeNames: ["Asha Patel", "Dev Patel"],
        householdName: "The Patels",
      }),
    ).rejects.toThrow();

    // Nothing committed: no household, no invitation, no response token.
    expect(await countsFor(event.id)).toEqual({
      adHocHouseholds: 0,
      invitations: 0,
      rsvps: 0,
      responseTokens: 0,
    });
  });

  it("does not accumulate a phantom household per retry", async () => {
    const host = await createUser();
    const { event, token } = await generalLinkFor(host.id);
    await failUpsertsWith(BOOM);

    // A guest who sees an error tries again. Each attempt used to leave its own
    // household, so three attempts inflated the host's invited count by three.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await expect(
        submitRsvp({
          token,
          status: "YES",
          partySize: 1,
          message: BOOM,
          attendeeNames: ["Asha Patel"],
        }),
      ).rejects.toThrow();
    }

    expect(await countsFor(event.id)).toEqual({
      adHocHouseholds: 0,
      invitations: 0,
      rsvps: 0,
      responseTokens: 0,
    });
  });

  it("commits exactly one household when the answer succeeds", async () => {
    const host = await createUser();
    const { event, token } = await generalLinkFor(host.id);

    const result = await submitRsvp({
      token,
      status: "YES",
      partySize: 2,
      attendeeNames: ["Asha Patel", "Dev Patel"],
      householdName: "The Patels",
    });

    expect(result.ok).toBe(true);
    expect(await countsFor(event.id)).toEqual({
      adHocHouseholds: 1,
      invitations: 1,
      rsvps: 1,
      responseTokens: 1,
    });

    // And the response token it handed back is live — the rollback fix must not
    // cost the guest the one credential that gets them back to their answer.
    if (result.ok) {
      expect(result.responseToken).toBeTruthy();
      const again = await submitRsvp({
        token: result.responseToken!,
        status: "NO",
      });
      expect(again.ok).toBe(true);
      expect(await countsFor(event.id)).toMatchObject({
        adHocHouseholds: 1,
        rsvps: 1,
      });
    }
  });

  it("still leaves no household behind when the answer is refused by validation", async () => {
    const host = await createUser();
    const { event, token } = await generalLinkFor(host.id);

    // The pre-existing guarantee, kept honest: validation sits around the
    // upsert, so a refusal never reaches the write at all.
    const result = await submitRsvp({
      token,
      status: "YES",
      partySize: 999,
      attendeeNames: ["Asha Patel"],
    });

    expect(result.ok).toBe(false);
    expect(await countsFor(event.id)).toEqual({
      adHocHouseholds: 0,
      invitations: 0,
      rsvps: 0,
      responseTokens: 0,
    });
  });
});
