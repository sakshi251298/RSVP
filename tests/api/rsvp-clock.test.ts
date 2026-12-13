import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { rsvpAttendance, rsvps } from "@/db/schema";
import { submitRsvp } from "@/services/submit-rsvp";
import { eventDashboard } from "@/services/dashboard";
import {
  createUser,
  createEvent,
  createFamily,
  createFamilyMember,
  createInvitation,
} from "../helpers/factories";

/**
 * One clock, injected, on both write paths.
 *
 * The insert set `created_at`/`updated_at` from the injected `now` (the app
 * clock) while `onConflictDoUpdate` set `updated_at` to SQL `now()` (the
 * database clock). Two clocks on one row: with skew between app and database,
 * or with any caller passing an explicit `now`, an edit could record
 * `updated_at` *earlier* than `created_at` — and the dashboard surfaces that
 * column to the host as "when they answered".
 *
 * `now` is a parameter everywhere else in submit-rsvp precisely so the
 * deadline's boundary and DST cases are testable as arguments. The update path
 * reaching past it to the database was the one place that broke the pattern.
 */

const FIRST = new Date("2026-03-01T12:00:00.000Z");
const LATER = new Date("2026-03-02T09:30:00.000Z");

async function invited() {
  const host = await createUser();
  const event = await createEvent(host.id, {
    rsvpDeadline: new Date("2026-04-01T00:00:00.000Z"),
  });
  const family = await createFamily(host.id);
  const elsa = await createFamilyMember(family.id, { name: "Elsa" });
  const { responseToken } = await createInvitation(event.id, family.id);
  return { host, event, family, elsa, responseToken };
}

const stored = async (eventId: string) => {
  const [row] = await getDb().select().from(rsvps).where(eq(rsvps.eventId, eventId));
  return row;
};

describe("submitRsvp uses the injected clock on both the insert and the update", () => {
  it("records the injected now as updatedAt when editing an existing answer", async () => {
    const { event, elsa, responseToken } = await invited();

    const first = await submitRsvp(
      { token: responseToken, attendance: [{ memberId: elsa.id, status: "YES" }] },
      FIRST,
    );
    expect(first.ok).toBe(true);

    const before = await stored(event.id);
    expect(before.createdAt.toISOString()).toBe(FIRST.toISOString());
    expect(before.updatedAt.toISOString()).toBe(FIRST.toISOString());

    // The same household changes its mind. This is the upsert's update branch.
    const second = await submitRsvp(
      { token: responseToken, attendance: [{ memberId: elsa.id, status: "NO" }] },
      LATER,
    );
    expect(second.ok).toBe(true);

    const after = await stored(event.id);
    expect(after.status).toBe("NO");
    // The update branch took the database's clock, not this one.
    expect(after.updatedAt.toISOString()).toBe(LATER.toISOString());
    // created_at is not touched by an edit.
    expect(after.createdAt.toISOString()).toBe(FIRST.toISOString());

    /*
      And the same for the per-person row, which has the same hazard in its own
      column: `set_at` is what the host reads as "when they answered", one
      person at a time, and the upsert's update branch writes it too.
    */
    const [row] = await getDb()
      .select({ setAt: rsvpAttendance.setAt, createdAt: rsvpAttendance.createdAt })
      .from(rsvpAttendance)
      .where(eq(rsvpAttendance.familyMemberId, elsa.id));
    expect(row.setAt.toISOString()).toBe(LATER.toISOString());
    expect(row.createdAt.toISOString()).toBe(FIRST.toISOString());
  });

  it("never records updatedAt earlier than createdAt", async () => {
    const { event, responseToken } = await invited();

    await submitRsvp({ token: responseToken, status: "MAYBE" }, FIRST);
    await submitRsvp({ token: responseToken, status: "YES" }, LATER);

    const row = await stored(event.id);
    expect(row.updatedAt.getTime()).toBeGreaterThanOrEqual(row.createdAt.getTime());
  });

  it("shows the host the injected answer time, not the database's", async () => {
    const { host, event, responseToken } = await invited();

    await submitRsvp({ token: responseToken, status: "YES" }, FIRST);
    await submitRsvp({ token: responseToken, status: "NO" }, LATER);

    // "respondedAt" on the dashboard is this column. A host reading it after an
    // edit must see when the edit happened, by the clock the app was given.
    const result = await eventDashboard(event.id, host.id, {
      query: null,
      statuses: null,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const [household] = result.value.households;
    expect(household.respondedAt?.toISOString()).toBe(LATER.toISOString());
  });

  it("uses the injected clock for a general-link household's first answer and its edit", async () => {
    const { event } = await invited();
    const { deriveToken } = await import("@/lib/tokens");
    const general = deriveToken("event-general", event.id, event.generalLinkTokenVersion);

    const first = await submitRsvp(
      { token: general, status: "YES", partySize: 2, householdName: "The Patels" },
      FIRST,
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const edited = await submitRsvp(
      { token: first.responseToken!, status: "MAYBE" },
      LATER,
    );
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;

    expect(edited.rsvp.updatedAt.toISOString()).toBe(LATER.toISOString());
    expect(edited.rsvp.createdAt.toISOString()).toBe(FIRST.toISOString());
  });
});
