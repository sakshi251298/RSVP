import { describe, it, expect } from "vitest";
import { and, eq } from "drizzle-orm";
import { POST } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { getDb } from "@/db/client";
import { families, invitations, rsvps } from "@/db/schema";
import { deriveToken } from "@/lib/tokens";
import { submitRsvp } from "@/services/submit-rsvp";
import { zonedWallClockToInstant } from "@/domain/deadline";
import { callJson } from "../helpers/call";
import {
  createUser,
  createFamily,
  createEvent,
  createInvitation,
} from "../helpers/factories";

/**
 * Submission rules, exercised through the public endpoint a guest actually
 * reaches: no account, no session header, just the link.
 *
 * The deadline's boundary and DST cases are pure-function tests in
 * tests/unit/deadline.test.ts, because an HTTP request cannot carry a `now`.
 * The one test here that calls the service directly does so to prove the
 * boundary is enforced in the real write path against the real database —
 * nothing is mocked there either.
 */

let ip = 0;
const nextIp = () => `198.51.100.${(ip += 1) % 250}`;

async function invited(eventOverrides: Parameters<typeof createEvent>[1] = {}) {
  const host = await createUser();
  const guest = await createUser();
  const event = await createEvent(host.id, eventOverrides);
  const family = await createFamily(guest.id);
  const { token, responseToken } = await createInvitation(event.id, family.id);
  return { host, guest, event, family, token, responseToken };
}

function post(token: string, body: unknown) {
  return callJson(POST, {
    url: `/api/v1/public/invitations/${token}/rsvp`,
    params: { token },
    json: body,
    ip: nextIp(),
  });
}

describe("a household answers with the owner's response link", () => {
  it("accepts YES with a party size that counts the respondent", async () => {
    const { responseToken } = await invited();
    const { status, body } = await post(responseToken, {
      status: "YES",
      partySize: 4,
      attendeeNames: ["Ada", "Grace", "Alan", "Edsger"],
      message: "No peanuts please",
    });

    expect(status).toBe(200);
    expect(body.status).toBe("YES");
    expect(body.partySize).toBe(4);
    expect(body.attendees).toEqual(["Ada", "Grace", "Alan", "Edsger"]);
  });

  it("accepts NO and records it as a party of zero", async () => {
    const { responseToken } = await invited();
    const { status, body } = await post(responseToken, { status: "NO" });

    expect(status).toBe(200);
    expect(body.status).toBe("NO");
    expect(body.partySize).toBe(0);
  });

  it("accepts MAYBE without a party size", async () => {
    const { responseToken } = await invited();
    const { status, body } = await post(responseToken, { status: "MAYBE" });

    expect(status).toBe(200);
    expect(body.status).toBe("MAYBE");
    expect(body.partySize).toBe(null);
  });
});

describe("the server refuses an answer the rules do not allow", () => {
  it("refuses a party larger than the event's maximum", async () => {
    const { responseToken } = await invited({ maxPartySize: 4 });
    const { status, body } = await post(responseToken, { status: "YES", partySize: 5 });

    expect(status).toBe(422);
    expect(body.error.code).toBe("PARTY_SIZE_ABOVE_MAXIMUM");
  });

  it("accepts a party exactly at the maximum", async () => {
    const { responseToken } = await invited({ maxPartySize: 4 });
    expect((await post(responseToken, { status: "YES", partySize: 4 })).status).toBe(200);
  });

  it("refuses YES with a party size of zero", async () => {
    const { responseToken } = await invited();
    const { status, body } = await post(responseToken, { status: "YES", partySize: 0 });

    expect(status).toBe(422);
    expect(body.error.code).toBe("PARTY_SIZE_TOO_SMALL");
  });

  it("refuses attendee names that disagree with the party size", async () => {
    const { responseToken } = await invited();
    const { status, body } = await post(responseToken, {
      status: "YES",
      partySize: 4,
      attendeeNames: ["Ada", "Grace"],
    });

    expect(status).toBe(422);
    expect(body.error.code).toBe("ATTENDEE_NAMES_INCONSISTENT");
  });

  it("refuses a submission after the deadline", async () => {
    const { responseToken } = await invited({
      rsvpDeadline: new Date(Date.now() - 60 * 60 * 1000),
    });
    const { status, body } = await post(responseToken, { status: "YES", partySize: 2 });

    expect(status).toBe(422);
    expect(body.error.code).toBe("DEADLINE_PASSED");
  });

  it("refuses a submission to a cancelled event", async () => {
    const { responseToken } = await invited({ status: "CANCELLED" });
    const { status, body } = await post(responseToken, { status: "YES", partySize: 2 });

    expect(status).toBe(422);
    expect(body.error.code).toBe("EVENT_CANCELLED");
  });

  it("refuses a submission to an unpublished event", async () => {
    const { responseToken } = await invited({ status: "DRAFT" });
    const { status, body } = await post(responseToken, { status: "YES", partySize: 2 });

    expect(status).toBe(422);
    expect(body.error.code).toBe("EVENT_NOT_PUBLISHED");
  });

  it("writes nothing when the answer is refused", async () => {
    const { event, family, responseToken } = await invited({ maxPartySize: 2 });
    await post(responseToken, { status: "YES", partySize: 9 });

    const rows = await getDb()
      .select({ id: rsvps.id })
      .from(rsvps)
      .where(and(eq(rsvps.eventId, event.id), eq(rsvps.familyId, family.id)));
    expect(rows).toHaveLength(0);
  });

  /**
   * The deadline at its exact instant, enforced where it is actually enforced.
   * `now` is a parameter of the write path, so this needs no clock mocking:
   * the same real service, the same real database, a chosen moment.
   */
  it("refuses at the exact deadline instant and accepts a millisecond earlier", async () => {
    const rsvpDeadline = zonedWallClockToInstant(
      "2026-03-08T09:00",
      "America/Chicago",
    );
    const { responseToken } = await invited({ rsvpDeadline, timezone: "America/Chicago" });

    const atTheMoment = await submitRsvp(
      { token: responseToken, status: "YES", partySize: 2 },
      rsvpDeadline,
    );
    expect(atTheMoment.ok).toBe(false);
    if (!atTheMoment.ok) expect(atTheMoment.reason).toBe("DEADLINE_PASSED");

    const justBefore = await submitRsvp(
      { token: responseToken, status: "YES", partySize: 2 },
      new Date(rsvpDeadline.getTime() - 1),
    );
    expect(justBefore.ok).toBe(true);
  });
});

describe("a guest arriving through the event's general link", () => {
  async function generalLink(overrides: Parameters<typeof createEvent>[1] = {}) {
    const host = await createUser();
    const event = await createEvent(host.id, overrides);
    return {
      event,
      token: deriveToken("event-general", event.id, event.generalLinkTokenVersion),
    };
  }

  it("is given an ad-hoc household rather than a NULL family", async () => {
    const { event, token } = await generalLink();
    const { status, body } = await post(token, {
      status: "YES",
      partySize: 2,
      attendeeNames: ["Rosa", "Bea"],
      householdName: "The Parks household",
    });

    expect(status).toBe(200);

    const [rsvp] = await getDb()
      .select()
      .from(rsvps)
      .where(eq(rsvps.eventId, event.id));
    expect(rsvp.familyId).not.toBeNull();
    expect(body.id).toBe(rsvp.id);

    const [family] = await getDb()
      .select()
      .from(families)
      .where(eq(families.id, rsvp.familyId));
    expect(family.isAdHoc).toBe(true);
    expect(family.ownerId).toBe(null);
    expect(family.name).toBe("The Parks household");
  });

  it("records the invitation as coming from the general link", async () => {
    const { event, token } = await generalLink();
    await post(token, { status: "YES", partySize: 1 });

    const [invitation] = await getDb()
      .select()
      .from(invitations)
      .where(eq(invitations.eventId, event.id));
    expect(invitation.source).toBe("GENERAL_LINK");
  });

  it("hands the guest a response token so they can come back to their own answer", async () => {
    const { token } = await generalLink();
    const { body } = await post(token, { status: "MAYBE" });
    expect(typeof body.responseToken).toBe("string");
    expect(body.responseToken.length).toBeGreaterThan(20);
  });

  it("gives two unrelated guests two households, each with one answer", async () => {
    const { event, token } = await generalLink();
    await post(token, { status: "YES", partySize: 2, householdName: "Okonkwo" });
    await post(token, { status: "NO", householdName: "Nakamura" });

    const rows = await getDb()
      .select({ familyId: rsvps.familyId })
      .from(rsvps)
      .where(eq(rsvps.eventId, event.id));

    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.familyId)).size).toBe(2);
  });

  it("holds an ad-hoc household to the same rules as an invited one", async () => {
    const { token } = await generalLink({ maxPartySize: 3 });
    const { status, body } = await post(token, { status: "YES", partySize: 9 });

    expect(status).toBe(422);
    expect(body.error.code).toBe("PARTY_SIZE_ABOVE_MAXIMUM");
  });

  it("creates no household at all when the answer is refused", async () => {
    const { event, token } = await generalLink({ status: "CANCELLED" });
    expect((await post(token, { status: "YES", partySize: 1 })).status).toBe(422);

    const rows = await getDb()
      .select({ id: invitations.id })
      .from(invitations)
      .where(eq(invitations.eventId, event.id));
    expect(rows).toHaveLength(0);
  });
});
