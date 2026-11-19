import { describe, it, expect } from "vitest";
import { GET } from "@/app/api/v1/events/[id]/dashboard/route";
import { POST as SUBMIT } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { deriveToken } from "@/lib/tokens";
import { invitations } from "@/db/schema";
import { callJson, callRoute } from "../helpers/call";
import {
  createUser,
  createFamily,
  createFamilyMember,
  createEvent,
  createInvitation,
} from "../helpers/factories";

/**
 * The host's dashboard.
 *
 * Every assertion here goes through the API the host actually calls. Nothing
 * reads a counter column, because there isn't one: the headcounts in these
 * responses are computed from the current responses on every request, and the
 * tests that matter most are the ones where an answer changes and the next read
 * has to tell the truth about it.
 */

async function dashboard(
  eventId: string,
  token: string,
  query = "",
): Promise<{ status: number; body: any }> {
  return callJson(GET, {
    url: `/api/v1/events/${eventId}/dashboard${query}`,
    params: { id: eventId },
    token,
  });
}

/**
 * Answer through the real public endpoint — the same path a guest uses, so the
 * dashboard is reading responses that were written exactly as production writes
 * them rather than rows a test invented.
 *
 * The credential is whatever the public RSVP endpoint currently accepts; it is
 * passed through this one helper so a change there is a change in one line.
 */
async function respond(
  submitToken: string,
  body: Record<string, unknown>,
  ip = "198.51.100.1",
) {
  const result = await callJson(SUBMIT, {
    url: `/api/v1/public/invitations/${submitToken}/rsvp`,
    method: "POST",
    params: { token: submitToken },
    json: body,
    ip,
  });
  expect(result.status).toBeLessThan(300);
  return result;
}

async function hostWithEvent() {
  const host = await createUser();
  const event = await createEvent(host.id, { title: "Diwali at the Patels" });
  return { host, event };
}

async function invitedHousehold(
  eventId: string,
  name: string,
  memberNames: string[] = [],
) {
  const owner = await createUser();
  const family = await createFamily(owner.id, { name });
  for (const memberName of memberNames) {
    await createFamilyMember(family.id, { name: memberName });
  }
  const invitation = await createInvitation(eventId, family.id);
  return { owner, family, ...invitation };
}

describe("the host dashboard", () => {
  it("lists one row per household, including those yet to answer", async () => {
    const { host, event } = await hostWithEvent();
    const patels = await invitedHousehold(event.id, "The Patels", [
      "Asha",
      "Ravi",
      "Mira",
      "Dev",
    ]);
    await invitedHousehold(event.id, "The Okonkwos", ["Ada", "Chidi"]);

    await respond(patels.responseToken, {
      status: "YES",
      partySize: 4,
      attendeeNames: ["Asha", "Ravi", "Mira", "Dev"],
      message: "Bringing dessert.",
    });

    const { status, body } = await dashboard(event.id, host.token);

    expect(status).toBe(200);
    // Four people answered as one household: one row, not four.
    expect(body.households).toHaveLength(2);

    const answered = body.households.find(
      (h: any) => h.householdName === "The Patels",
    );
    expect(answered.status).toBe("YES");
    expect(answered.partySize).toBe(4);
    expect(answered.attendeeNames).toEqual(["Asha", "Ravi", "Mira", "Dev"]);
    expect(answered.message).toBe("Bringing dessert.");
    expect(answered.respondedAt).not.toBeNull();

    const silent = body.households.find(
      (h: any) => h.householdName === "The Okonkwos",
    );
    expect(silent.status).toBeNull();
    expect(silent.respondedAt).toBeNull();
  });

  it("reports household counts and attendee counts as separate figures", async () => {
    const { host, event } = await hostWithEvent();
    const yes = await invitedHousehold(event.id, "The Patels");
    const alsoYes = await invitedHousehold(event.id, "The Okonkwos");
    const maybe = await invitedHousehold(event.id, "The Lindqvists");
    const no = await invitedHousehold(event.id, "The Aguilars");
    await invitedHousehold(event.id, "The Novaks"); // never answers

    await respond(yes.responseToken, { status: "YES", partySize: 4 });
    await respond(alsoYes.responseToken, { status: "YES", partySize: 2 });
    await respond(maybe.responseToken, { status: "MAYBE", partySize: 3 });
    await respond(no.responseToken, { status: "NO", partySize: 0 });

    const { body } = await dashboard(event.id, host.token);

    // Households — four answers from five invited households.
    expect(body.summary.households).toEqual({
      invited: 5,
      responded: 4,
      pending: 1,
      yes: 2,
      no: 1,
      maybe: 1,
    });

    // People — a household of four counts four, not one and not five. The two
    // yes households are 4 + 2 = 6 confirmed; the maybe household is 3
    // tentative and is NOT folded into the confirmed figure.
    expect(body.summary.attendees).toEqual({
      confirmed: 6,
      tentative: 3,
    });

    // Response rate is households, and is labelled as such.
    expect(body.summary.responseRate.respondedHouseholds).toBe(4);
    expect(body.summary.responseRate.invitedHouseholds).toBe(5);
    expect(body.summary.responseRate.percent).toBe(80);
  });

  /**
   * The single most important behaviour on this screen, and the reason the
   * headcount is derived rather than stored. A counter would need decrementing
   * here; nothing is decremented, because nothing was ever incremented.
   */
  it("drops a household from the confirmed headcount when it switches YES to NO", async () => {
    const { host, event } = await hostWithEvent();
    const switching = await invitedHousehold(event.id, "The Patels");
    const staying = await invitedHousehold(event.id, "The Okonkwos");

    await respond(switching.responseToken, { status: "YES", partySize: 4 });
    await respond(staying.responseToken, { status: "YES", partySize: 2 });

    const before = await dashboard(event.id, host.token);
    expect(before.body.summary.attendees.confirmed).toBe(6);
    expect(before.body.summary.households.yes).toBe(2);

    // The same household answers again. One household, one answer: the old one
    // is replaced, not added to.
    await respond(switching.responseToken, { status: "NO", partySize: 0 });

    const after = await dashboard(event.id, host.token);
    expect(after.body.summary.attendees.confirmed).toBe(2);
    expect(after.body.summary.households).toMatchObject({
      invited: 2,
      responded: 2,
      yes: 1,
      no: 1,
      pending: 0,
    });
    // And still one row for that household, now reading NO.
    expect(after.body.households).toHaveLength(2);
    expect(
      after.body.households.find((h: any) => h.householdName === "The Patels")
        .status,
    ).toBe("NO");
  });

  it("follows a party-size edit on the next read", async () => {
    const { host, event } = await hostWithEvent();
    const household = await invitedHousehold(event.id, "The Patels");

    await respond(household.responseToken, { status: "YES", partySize: 5 });
    expect((await dashboard(event.id, host.token)).body.summary.attendees.confirmed).toBe(5);

    await respond(household.responseToken, { status: "YES", partySize: 2 });
    expect((await dashboard(event.id, host.token)).body.summary.attendees.confirmed).toBe(2);

    // And YES -> MAYBE moves the people from confirmed to tentative, rather
    // than counting them in both.
    await respond(household.responseToken, { status: "MAYBE", partySize: 2 });
    const { body } = await dashboard(event.id, host.token);
    expect(body.summary.attendees).toEqual({ confirmed: 0, tentative: 2 });
  });

  it("stops counting a household whose invitation was withdrawn", async () => {
    const { host, event } = await hostWithEvent();
    const invited = await invitedHousehold(event.id, "The Patels");
    const withdrawn = await invitedHousehold(event.id, "The Okonkwos");

    await respond(invited.responseToken, { status: "YES", partySize: 3 });
    await respond(withdrawn.responseToken, { status: "YES", partySize: 2 });
    expect((await dashboard(event.id, host.token)).body.summary.attendees.confirmed).toBe(5);

    // The host-facing revoke endpoint is not built yet (it belongs to the
    // invitation slice, not this one), so the withdrawal is written the way
    // that endpoint will write it: `revoked_at` on the invitation.
    await getDb()
      .update(invitations)
      .set({ revokedAt: new Date() })
      .where(eq(invitations.id, withdrawn.invitation.id));

    const { body } = await dashboard(event.id, host.token);
    expect(body.summary.attendees.confirmed).toBe(3);
    expect(body.summary.households.invited).toBe(1);
    expect(body.households).toHaveLength(1);
  });

  it("refuses to show one host's dashboard to another host", async () => {
    const { host, event } = await hostWithEvent();
    const household = await invitedHousehold(event.id, "The Patels");
    await respond(household.responseToken, { status: "YES", partySize: 4 });

    const stranger = await createUser();
    const refused = await dashboard(event.id, stranger.token);

    // 404, not 403: confirming the id exists would already tell a stranger
    // that somebody is hosting something here.
    expect(refused.status).toBe(404);
    expect(JSON.stringify(refused.body)).not.toContain("The Patels");

    const anonymous = await callJson(GET, {
      url: `/api/v1/events/${event.id}/dashboard`,
      params: { id: event.id },
    });
    expect(anonymous.status).toBe(401);
  });

  it("filters the list by status without changing the numbers", async () => {
    const { host, event } = await hostWithEvent();
    const yes = await invitedHousehold(event.id, "The Patels");
    const no = await invitedHousehold(event.id, "The Okonkwos");
    await invitedHousehold(event.id, "The Novaks");

    await respond(yes.responseToken, { status: "YES", partySize: 4 });
    await respond(no.responseToken, { status: "NO", partySize: 0 });

    const onlyYes = await dashboard(event.id, host.token, "?status=YES");
    expect(onlyYes.body.households.map((h: any) => h.householdName)).toEqual([
      "The Patels",
    ]);

    const pending = await dashboard(event.id, host.token, "?status=PENDING");
    expect(pending.body.households.map((h: any) => h.householdName)).toEqual([
      "The Novaks",
    ]);

    const either = await dashboard(event.id, host.token, "?status=YES,NO");
    expect(either.body.households).toHaveLength(2);

    // The caterer's number must not move because the host narrowed the view.
    expect(onlyYes.body.summary.attendees.confirmed).toBe(4);
    expect(onlyYes.body.summary.households.invited).toBe(3);
    // What the filter did produce is reported separately.
    expect(onlyYes.body.filter).toEqual({
      query: null,
      statuses: ["YES"],
      matchedHouseholds: 1,
    });
  });

  it("searches households by name, guest name and message", async () => {
    const { host, event } = await hostWithEvent();
    const patels = await invitedHousehold(event.id, "The Patels");
    const okonkwos = await invitedHousehold(event.id, "The Okonkwos");
    const novaks = await invitedHousehold(event.id, "The Novaks");

    await respond(patels.responseToken, {
      status: "YES",
      partySize: 2,
      attendeeNames: ["Asha", "Ravi"],
    });
    await respond(okonkwos.responseToken, {
      status: "YES",
      partySize: 1,
      attendeeNames: ["Ada"],
      message: "Bringing a highchair.",
    });
    await respond(novaks.responseToken, { status: "NO", partySize: 0 });

    const byHousehold = await dashboard(event.id, host.token, "?q=patel");
    expect(byHousehold.body.households.map((h: any) => h.householdName)).toEqual([
      "The Patels",
    ]);

    // A guest name the host half-remembers, in a household named differently.
    const byGuest = await dashboard(event.id, host.token, "?q=ada");
    expect(byGuest.body.households.map((h: any) => h.householdName)).toEqual([
      "The Okonkwos",
    ]);

    const byMessage = await dashboard(event.id, host.token, "?q=highchair");
    expect(byMessage.body.households).toHaveLength(1);

    const nothing = await dashboard(event.id, host.token, "?q=zzzz");
    expect(nothing.body.households).toHaveLength(0);
    expect(nothing.body.filter.matchedHouseholds).toBe(0);
    // Still three invited households and one person confirmed per yes answer.
    expect(nothing.body.summary.households.invited).toBe(3);
    expect(nothing.body.summary.attendees.confirmed).toBe(3);
  });

  it("carries the links the host has to hand out", async () => {
    const { host, event } = await hostWithEvent();
    const household = await invitedHousehold(event.id, "The Patels");

    const { body } = await dashboard(event.id, host.token);

    // The household's own invitation link, so the host can copy it in one
    // click and re-send it to a guest who lost the email.
    const row = body.households[0];
    expect(row.invitationToken).toEqual(household.token);
    expect(row.invitationPath).toBe(`/invite/${household.token}`);

    // And the event's general link, for posting somewhere public.
    expect(typeof body.event.generalLinkToken).toBe("string");
  });

  it("counts a household that arrived through the general link", async () => {
    const { host, event } = await hostWithEvent();
    const invited = await invitedHousehold(event.id, "The Patels");
    await respond(invited.responseToken, { status: "YES", partySize: 2 });

    // Nobody listed these people: they opened the event's public link and
    // answered. They are a household like any other on this screen.
    const generalLink = deriveToken(
      "event-general",
      event.id,
      event.generalLinkTokenVersion,
    );
    await respond(
      generalLink,
      {
        status: "YES",
        partySize: 3,
        householdName: "The Okonkwos",
        attendeeNames: ["Ada", "Chidi", "Ngozi"],
      },
      "198.51.100.42",
    );

    const { body } = await dashboard(event.id, host.token);

    expect(body.summary.households.invited).toBe(2);
    expect(body.summary.attendees.confirmed).toBe(5);
    const adHoc = body.households.find((h: any) => h.isAdHoc);
    expect(adHoc.householdName).toContain("Okonkwo");
    expect(adHoc.attendeeNames).toEqual(["Ada", "Chidi", "Ngozi"]);
  });

  it("exports the guest list as CSV", async () => {
    const { host, event } = await hostWithEvent();
    const patels = await invitedHousehold(event.id, "The Patels");
    await invitedHousehold(event.id, "The Novaks");

    await respond(patels.responseToken, {
      status: "YES",
      partySize: 2,
      attendeeNames: ["Asha", "Ravi"],
      message: 'Said "yes", with a comma',
    });

    const response = await callRoute(GET, {
      url: `/api/v1/events/${event.id}/dashboard?format=csv`,
      params: { id: event.id },
      token: host.token,
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/csv");
    expect(response.headers.get("content-disposition")).toContain("attachment");

    const csv = await response.text();
    const lines = csv.trim().split("\n");
    expect(lines[0]).toBe(
      "Household,Status,Party size,Guests,Message,Last updated",
    );
    // One line per household, the unanswered one included.
    expect(lines).toHaveLength(3);

    const patelLine = lines.find((l) => l.includes("The Patels"))!;
    // Commas and quotes inside a field survive, so a spreadsheet reads the
    // same columns the host saw.
    expect(patelLine).toContain('"Asha, Ravi"');
    expect(patelLine).toContain('"Said ""yes"", with a comma"');
    expect(patelLine).toContain(",YES,2,");

    const novakLine = lines.find((l) => l.includes("The Novaks"))!;
    expect(novakLine).toContain("PENDING");

    // A stranger gets nothing, in this format too.
    const stranger = await createUser();
    const refused = await callRoute(GET, {
      url: `/api/v1/events/${event.id}/dashboard?format=csv`,
      params: { id: event.id },
      token: stranger.token,
    });
    expect(refused.status).toBe(404);
  });
});
