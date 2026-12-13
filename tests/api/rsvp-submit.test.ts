import { describe, it, expect } from "vitest";
import { and, eq } from "drizzle-orm";
import { POST } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { getDb } from "@/db/client";
import { families, invitations, rsvpAttendance, rsvps } from "@/db/schema";
import { deriveToken } from "@/lib/tokens";
import { submitRsvp } from "@/services/submit-rsvp";
import { zonedWallClockToInstant } from "@/domain/deadline";
import { callJson } from "../helpers/call";
import {
  createUser,
  createFamily,
  createFamilyMember,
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

/**
 * A listed household of three: Elsa is the main member, so her credential can
 * answer for all of them; Astrid's and Nils's answer for themselves alone.
 */
async function invited(eventOverrides: Parameters<typeof createEvent>[1] = {}) {
  const host = await createUser();
  const guest = await createUser();
  const event = await createEvent(host.id, eventOverrides);
  const family = await createFamily(guest.id);
  const elsa = await createFamilyMember(family.id, { name: "Elsa" });
  const astrid = await createFamilyMember(family.id, { name: "Astrid" });
  const nils = await createFamilyMember(family.id, { name: "Nils" });
  const { token, responseToken, linkFor } = await createInvitation(
    event.id,
    family.id,
  );
  return {
    host,
    guest,
    event,
    family,
    token,
    elsa,
    astrid,
    nils,
    /** Elsa's — the main member's, which reaches the whole household. */
    responseToken,
    linkFor,
  };
}

function post(token: string, body: unknown) {
  return callJson(POST, {
    url: `/api/v1/public/invitations/${token}/rsvp`,
    params: { token },
    json: body,
    ip: nextIp(),
  });
}

describe("a listed household answers person by person", () => {
  it("lets the main member accept for everybody in one submission", async () => {
    const { responseToken, elsa, astrid, nils } = await invited();
    const { status, body } = await post(responseToken, {
      attendance: [
        { memberId: elsa.id, status: "YES" },
        { memberId: astrid.id, status: "YES" },
        { memberId: nils.id, status: "YES" },
      ],
      message: "No peanuts please",
    });

    expect(status).toBe(200);
    expect(body.answerShape).toBe("PER_MEMBER");
    expect(body.attendance).toEqual([
      { memberId: elsa.id, name: "Elsa", status: "YES" },
      { memberId: astrid.id, name: "Astrid", status: "YES" },
      { memberId: nils.id, name: "Nils", status: "YES" },
    ]);
    // The household's one word is derived from the people, not stated.
    expect(body.status).toBe("YES");
    // And the number is gone: a listed household's headcount is its people.
    expect(body.partySize).toBe(null);
    expect(body.message).toBe("No peanuts please");
  });

  it("takes a bare status as the holder's own answer and nobody else's", async () => {
    const { responseToken, elsa } = await invited();
    const { status, body } = await post(responseToken, { status: "MAYBE" });

    expect(status).toBe(200);
    // Even for the main member: answering for the household is the explicit
    // act, so the least the credential allows is what a bare status means.
    expect(body.attendance).toEqual([
      { memberId: elsa.id, name: "Elsa", status: "MAYBE" },
    ]);
    expect(body.status).toBe("MAYBE");
  });

  it("records a mixed household as mixed, and sums it to its strongest word", async () => {
    const { responseToken, elsa, astrid, nils } = await invited();
    const { body } = await post(responseToken, {
      attendance: [
        { memberId: elsa.id, status: "YES" },
        { memberId: astrid.id, status: "MAYBE" },
        { memberId: nils.id, status: "NO" },
      ],
    });

    expect(body.attendance.map((a: { status: string }) => a.status)).toEqual([
      "YES",
      "MAYBE",
      "NO",
    ]);
    // One chair certain, one to keep in mind, one not needed — and the
    // household reads YES, which is the only word that does not lose the YES.
    expect(body.status).toBe("YES");
  });

  it("records a household where everybody declines as NO", async () => {
    const { responseToken, elsa, astrid, nils } = await invited();
    const { body } = await post(responseToken, {
      attendance: [
        { memberId: elsa.id, status: "NO" },
        { memberId: astrid.id, status: "NO" },
        { memberId: nils.id, status: "NO" },
      ],
    });

    expect(body.status).toBe("NO");
    expect(body.partySize).toBe(null);
  });

  it("lets an ordinary member answer for themselves", async () => {
    const { linkFor, astrid } = await invited();
    const { status, body } = await post(linkFor(astrid.id)!, { status: "YES" });

    expect(status).toBe(200);
    expect(body.attendance).toEqual([
      { memberId: astrid.id, name: "Astrid", status: "YES" },
    ]);
  });

  /**
   * The acceptance criterion this ticket exists for, stated as a test: a guest
   * can answer their own invitation, and cannot answer anybody else's.
   */
  it("refuses an ordinary member answering for somebody else", async () => {
    const { linkFor, astrid, nils } = await invited();
    const { status, body } = await post(linkFor(astrid.id)!, {
      attendance: [{ memberId: nils.id, status: "NO" }],
    });

    expect(status).toBe(403);
    expect(body.error.code).toBe("CANNOT_ANSWER_FOR_OTHERS");
  });

  it("refuses them even when they name themselves alongside somebody else", async () => {
    const { linkFor, astrid, nils } = await invited();
    const { status, body } = await post(linkFor(astrid.id)!, {
      attendance: [
        { memberId: astrid.id, status: "YES" },
        { memberId: nils.id, status: "YES" },
      ],
    });

    expect(status).toBe(403);
    expect(body.error.code).toBe("CANNOT_ANSWER_FOR_OTHERS");
  });

  /**
   * The refusal above must not double as a way to find out who is in another
   * household: a non-main member is told the same thing whether the id they
   * named exists or not.
   */
  it("tells them the same thing about a member of another household entirely", async () => {
    const { linkFor, astrid } = await invited();
    const stranger = await invited();
    const { status, body } = await post(linkFor(astrid.id)!, {
      attendance: [{ memberId: stranger.nils.id, status: "YES" }],
    });

    expect(status).toBe(403);
    expect(body.error.code).toBe("CANNOT_ANSWER_FOR_OTHERS");
  });

  it("refuses the main member naming somebody not in their household", async () => {
    const { responseToken } = await invited();
    const stranger = await invited();
    const { status, body } = await post(responseToken, {
      attendance: [{ memberId: stranger.nils.id, status: "YES" }],
    });

    expect(status).toBe(422);
    expect(body.error.code).toBe("MEMBER_NOT_IN_HOUSEHOLD");
  });

  /**
   * Last write wins, per person. Two members answering in sequence must not
   * overwrite each other: the household ends with both answers, not the later
   * one applied to everybody.
   */
  it("keeps each person's own latest answer when two of them answer in turn", async () => {
    const { responseToken, linkFor, elsa, astrid, nils } = await invited();

    // Elsa accepts for all three.
    await post(responseToken, {
      attendance: [
        { memberId: elsa.id, status: "YES" },
        { memberId: astrid.id, status: "YES" },
        { memberId: nils.id, status: "YES" },
      ],
    });
    // Astrid then changes her own mind, and only her own.
    const { body } = await post(linkFor(astrid.id)!, { status: "MAYBE" });

    expect(body.attendance).toEqual([
      { memberId: elsa.id, name: "Elsa", status: "YES" },
      { memberId: astrid.id, name: "Astrid", status: "MAYBE" },
      { memberId: nils.id, name: "Nils", status: "YES" },
    ]);
    expect(body.status).toBe("YES");
  });

  it("lets the main member overwrite an answer a member gave for themselves", async () => {
    const { responseToken, linkFor, astrid } = await invited();
    await post(linkFor(astrid.id)!, { status: "NO" });

    const { body } = await post(responseToken, {
      attendance: [{ memberId: astrid.id, status: "YES" }],
    });

    expect(body.attendance).toEqual([
      { memberId: astrid.id, name: "Astrid", status: "YES" },
    ]);
  });

  it("collapses a member named twice in one submission to the last word stated", async () => {
    const { responseToken, astrid } = await invited();
    const { status, body } = await post(responseToken, {
      attendance: [
        { memberId: astrid.id, status: "YES" },
        { memberId: astrid.id, status: "NO" },
      ],
    });

    expect(status).toBe(200);
    expect(body.attendance).toEqual([
      { memberId: astrid.id, name: "Astrid", status: "NO" },
    ]);
  });
});

describe("the server refuses an answer the rules do not allow", () => {
  it("refuses a party size from a household whose people are named", async () => {
    const { responseToken, elsa } = await invited();
    const { status, body } = await post(responseToken, {
      attendance: [{ memberId: elsa.id, status: "YES" }],
      partySize: 4,
    });

    /*
      Refused, not ignored. A household of three with a party size of four
      names nobody, and a guest who typed 4 then saw a headcount of 1 would
      have no way to tell what happened to their number.
    */
    expect(status).toBe(422);
    expect(body.error.code).toBe("PARTY_SIZE_NOT_APPLICABLE");
  });

  it("refuses typed-in attendee names from a household whose people are named", async () => {
    const { responseToken, elsa } = await invited();
    const { status, body } = await post(responseToken, {
      attendance: [{ memberId: elsa.id, status: "YES" }],
      attendeeNames: ["Ada", "Grace"],
    });

    expect(status).toBe(422);
    expect(body.error.code).toBe("ATTENDEE_NAMES_NOT_APPLICABLE");
  });

  it("refuses a submission that answers for nobody", async () => {
    const { responseToken } = await invited();
    const { status, body } = await post(responseToken, { attendance: [] });

    expect(status).toBe(422);
    expect(body.error.code).toBe("ATTENDANCE_REQUIRED");
  });

  /**
   * The max party size, and what it is for.
   *
   * It governs the one place a guest types an unchecked number — the general
   * link — and nowhere else. The host built a listed household themselves, so
   * its size is already their own decision; refusing Elsa with "this event
   * allows at most 2 people per household" would be asking her to leave one of
   * her children at home, which she cannot do from this form.
   */
  it("does not hold a listed household to the event's maximum party size", async () => {
    const { responseToken, elsa, astrid, nils } = await invited({
      maxPartySize: 2,
    });
    const { status, body } = await post(responseToken, {
      attendance: [
        { memberId: elsa.id, status: "YES" },
        { memberId: astrid.id, status: "YES" },
        { memberId: nils.id, status: "YES" },
      ],
    });

    expect(status).toBe(200);
    expect(body.attendance).toHaveLength(3);
  });

  it("refuses a submission after the deadline", async () => {
    const { responseToken, elsa } = await invited({
      rsvpDeadline: new Date(Date.now() - 60 * 60 * 1000),
    });
    const { status, body } = await post(responseToken, {
      attendance: [{ memberId: elsa.id, status: "YES" }],
    });

    expect(status).toBe(422);
    expect(body.error.code).toBe("DEADLINE_PASSED");
  });

  it("refuses a submission to a cancelled event", async () => {
    const { responseToken, elsa } = await invited({ status: "CANCELLED" });
    const { status, body } = await post(responseToken, {
      attendance: [{ memberId: elsa.id, status: "YES" }],
    });

    expect(status).toBe(422);
    expect(body.error.code).toBe("EVENT_CANCELLED");
  });

  it("refuses a submission to an unpublished event", async () => {
    const { responseToken, elsa } = await invited({ status: "DRAFT" });
    const { status, body } = await post(responseToken, {
      attendance: [{ memberId: elsa.id, status: "YES" }],
    });

    expect(status).toBe(422);
    expect(body.error.code).toBe("EVENT_NOT_PUBLISHED");
  });

  it("writes nothing when the answer is refused", async () => {
    const { event, family, responseToken, elsa } = await invited({
      status: "CANCELLED",
    });
    await post(responseToken, {
      attendance: [{ memberId: elsa.id, status: "YES" }],
    });

    const rows = await getDb()
      .select({ id: rsvps.id })
      .from(rsvps)
      .where(and(eq(rsvps.eventId, event.id), eq(rsvps.familyId, family.id)));
    expect(rows).toHaveLength(0);

    const attendance = await getDb()
      .select({ id: rsvpAttendance.id })
      .from(rsvpAttendance)
      .where(eq(rsvpAttendance.eventId, event.id));
    expect(attendance).toHaveLength(0);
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
    const { responseToken, elsa } = await invited({
      rsvpDeadline,
      timezone: "America/Chicago",
    });
    const answer = { attendance: [{ memberId: elsa.id, status: "YES" as const }] };

    const atTheMoment = await submitRsvp(
      { token: responseToken, ...answer },
      rsvpDeadline,
    );
    expect(atTheMoment.ok).toBe(false);
    if (!atTheMoment.ok) expect(atTheMoment.reason).toBe("DEADLINE_PASSED");

    const justBefore = await submitRsvp(
      { token: responseToken, ...answer },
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

  /**
   * The general link is where the maximum party size still bites, and the only
   * place: this is the one number in the product a guest types that nobody has
   * checked.
   */
  it("holds a guest's typed number to the event's maximum", async () => {
    const { token } = await generalLink({ maxPartySize: 3 });
    const { status, body } = await post(token, { status: "YES", partySize: 9 });

    expect(status).toBe(422);
    expect(body.error.code).toBe("PARTY_SIZE_ABOVE_MAXIMUM");
  });

  it("accepts a party exactly at the maximum", async () => {
    const { token } = await generalLink({ maxPartySize: 4 });
    expect((await post(token, { status: "YES", partySize: 4 })).status).toBe(200);
  });

  it("refuses YES with a party size of zero", async () => {
    const { token } = await generalLink();
    const { status, body } = await post(token, { status: "YES", partySize: 0 });

    expect(status).toBe(422);
    expect(body.error.code).toBe("PARTY_SIZE_TOO_SMALL");
  });

  it("refuses attendee names that disagree with the party size", async () => {
    const { token } = await generalLink();
    const { status, body } = await post(token, {
      status: "YES",
      partySize: 4,
      attendeeNames: ["Ada", "Grace"],
    });

    expect(status).toBe(422);
    expect(body.error.code).toBe("ATTENDEE_NAMES_INCONSISTENT");
  });

  it("refuses per-person attendance from a guest with no named household", async () => {
    const { token } = await generalLink();
    const { status, body } = await post(token, {
      attendance: [
        { memberId: "00000000-0000-4000-8000-000000000000", status: "YES" },
      ],
    });

    expect(status).toBe(422);
    expect(body.error.code).toBe("ATTENDANCE_NOT_APPLICABLE");
  });

  it("records an unlisted guest's answer as a party size, explicitly", async () => {
    const { token } = await generalLink();
    const { body } = await post(token, { status: "YES", partySize: 2 });

    // A column, not an absent per-member list: the two shapes are told apart
    // by what the row says it is, never by which fields happen to be null.
    expect(body.answerShape).toBe("PARTY_SIZE");
    expect(body.partySize).toBe(2);
    expect(body.attendance).toEqual([]);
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
