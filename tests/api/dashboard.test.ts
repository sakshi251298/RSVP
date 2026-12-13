import { describe, it, expect } from "vitest";
import { GET } from "@/app/api/v1/events/[id]/dashboard/route";
import { POST as SUBMIT } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { deriveToken } from "@/lib/tokens";
import { invitations } from "@/db/schema";
import { removeMember } from "@/services/families";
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

/**
 * A listed household with named people in it.
 *
 * Every listed household has at least one member now: a household with nobody
 * in it has nobody to invite, nobody to count and nobody to hold a credential,
 * so the default is one person named after the household.
 */
async function invitedHousehold(
  eventId: string,
  name: string,
  memberNames: string[] = [`${name} (one)`],
) {
  const owner = await createUser();
  const family = await createFamily(owner.id, { name });
  const members = [];
  for (const memberName of memberNames) {
    members.push(await createFamilyMember(family.id, { name: memberName }));
  }
  const invitation = await createInvitation(eventId, family.id);
  return { owner, family, members, ...invitation };
}

/** Everybody in the household says the same thing, in one submission. */
const allSay = (
  members: { id: string }[],
  status: "YES" | "NO" | "MAYBE",
) => ({ attendance: members.map((m) => ({ memberId: m.id, status })) });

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
      ...allSay(patels.members, "YES"),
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
    expect(answered.answerShape).toBe("PER_MEMBER");
    // The headcount is the people, not a number the household declared, so the
    // stored party size stays null and the host reads `confirmed` instead.
    expect(answered.partySize).toBeNull();
    expect(answered.confirmed).toBe(4);
    expect(answered.tentative).toBe(0);
    expect(answered.attendeeNames).toEqual(["Asha", "Ravi", "Mira", "Dev"]);
    // And who said what, which is the thing the old single status hid.
    expect(
      answered.attendance.map((a: any) => [a.name, a.status, a.isPrimary]),
    ).toEqual([
      ["Asha", "YES", true],
      ["Ravi", "YES", false],
      ["Mira", "YES", false],
      ["Dev", "YES", false],
    ]);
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
    const yes = await invitedHousehold(event.id, "The Patels", [
      "Asha",
      "Ravi",
      "Mira",
      "Dev",
    ]);
    const alsoYes = await invitedHousehold(event.id, "The Okonkwos", [
      "Ada",
      "Chidi",
    ]);
    const maybe = await invitedHousehold(event.id, "The Lindqvists", [
      "Elsa",
      "Astrid",
      "Nils",
    ]);
    const no = await invitedHousehold(event.id, "The Aguilars", ["Rosa"]);
    await invitedHousehold(event.id, "The Novaks"); // never answers

    await respond(yes.responseToken, allSay(yes.members, "YES"));
    await respond(alsoYes.responseToken, allSay(alsoYes.members, "YES"));
    await respond(maybe.responseToken, allSay(maybe.members, "MAYBE"));
    await respond(no.responseToken, allSay(no.members, "NO"));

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
    // tentative and is NOT folded into the confirmed figure. These are counted
    // from the people themselves now rather than from a number each household
    // declared, which is what makes the next test possible at all.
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
   * The household that is part coming and part unsure, which the old model
   * could not express at all: one status per household forced Elsa's yes and
   * Astrid's maybe into a single word, and whichever word won was wrong for
   * somebody. Two chairs to lay and one to keep in mind, from one household.
   */
  it("counts a part-confirmed household in both figures without double-counting it", async () => {
    const { host, event } = await hostWithEvent();
    const lindqvists = await invitedHousehold(event.id, "The Lindqvists", [
      "Elsa",
      "Astrid",
      "Nils",
    ]);
    const [elsa, astrid, nils] = lindqvists.members;

    await respond(lindqvists.responseToken, {
      attendance: [
        { memberId: elsa.id, status: "YES" },
        { memberId: astrid.id, status: "MAYBE" },
        { memberId: nils.id, status: "NO" },
      ],
    });

    const { body } = await dashboard(event.id, host.token);

    expect(body.summary.attendees).toEqual({ confirmed: 1, tentative: 1 });
    // One household, counted once, and in the bucket its strongest answer puts
    // it: a household with anybody coming is a household that is coming.
    expect(body.summary.households).toMatchObject({
      invited: 1,
      responded: 1,
      yes: 1,
      maybe: 0,
      no: 0,
    });

    const row = body.households[0];
    expect(row.confirmed).toBe(1);
    expect(row.tentative).toBe(1);
    // Nils is not on the list of who is coming, but he is on the list of who
    // answered — a declining member is not a missing one.
    expect(row.attendeeNames).toEqual(["Elsa", "Astrid"]);
    expect(row.attendance).toHaveLength(3);
  });

  it("shows a member who has not answered as unanswered, beside those who have", async () => {
    const { host, event } = await hostWithEvent();
    const household = await invitedHousehold(event.id, "The Patels", [
      "Asha",
      "Ravi",
    ]);
    const [asha] = household.members;

    await respond(household.responseToken, {
      attendance: [{ memberId: asha.id, status: "YES" }],
    });

    const { body } = await dashboard(event.id, host.token);
    const row = body.households[0];

    expect(row.attendance.map((a: any) => [a.name, a.status])).toEqual([
      ["Asha", "YES"],
    ]);
    // Ravi has no row, which is not the same as a no: the household reads YES
    // for one confirmed person, and the host can see that one of two answered.
    expect(row.confirmed).toBe(1);
    expect(row.status).toBe("YES");
  });

  /**
   * The single most important behaviour on this screen, and the reason the
   * headcount is derived rather than stored. A counter would need decrementing
   * here; nothing is decremented, because nothing was ever incremented.
   */
  it("drops a household from the confirmed headcount when it switches YES to NO", async () => {
    const { host, event } = await hostWithEvent();
    const switching = await invitedHousehold(event.id, "The Patels", [
      "Asha",
      "Ravi",
      "Mira",
      "Dev",
    ]);
    const staying = await invitedHousehold(event.id, "The Okonkwos", [
      "Ada",
      "Chidi",
    ]);

    await respond(switching.responseToken, allSay(switching.members, "YES"));
    await respond(staying.responseToken, allSay(staying.members, "YES"));

    const before = await dashboard(event.id, host.token);
    expect(before.body.summary.attendees.confirmed).toBe(6);
    expect(before.body.summary.households.yes).toBe(2);

    // The same household answers again. One household, one answer: the old one
    // is replaced, not added to.
    await respond(switching.responseToken, allSay(switching.members, "NO"));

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

  it("follows a change of mind, person by person, on the next read", async () => {
    const { host, event } = await hostWithEvent();
    const household = await invitedHousehold(event.id, "The Patels", [
      "Asha",
      "Ravi",
      "Mira",
      "Dev",
      "Zubin",
    ]);
    const members = household.members;
    const confirmed = async () =>
      (await dashboard(event.id, host.token)).body.summary.attendees;

    await respond(household.responseToken, allSay(members, "YES"));
    expect((await confirmed()).confirmed).toBe(5);

    // Three of the five drop out. The figure falls by exactly three, because
    // it is counted from the people and not adjusted by anybody.
    await respond(household.responseToken, {
      attendance: members
        .slice(2)
        .map((m) => ({ memberId: m.id, status: "NO" as const })),
    });
    expect((await confirmed()).confirmed).toBe(2);

    // And YES -> MAYBE moves those two from confirmed to tentative, rather
    // than counting them in both.
    await respond(household.responseToken, {
      attendance: members
        .slice(0, 2)
        .map((m) => ({ memberId: m.id, status: "MAYBE" as const })),
    });
    expect(await confirmed()).toEqual({ confirmed: 0, tentative: 2 });
  });

  it("stops counting a household whose invitation was withdrawn", async () => {
    const { host, event } = await hostWithEvent();
    const invited = await invitedHousehold(event.id, "The Patels", [
      "Asha",
      "Ravi",
      "Mira",
    ]);
    const withdrawn = await invitedHousehold(event.id, "The Okonkwos", [
      "Ada",
      "Chidi",
    ]);

    await respond(invited.responseToken, allSay(invited.members, "YES"));
    await respond(withdrawn.responseToken, allSay(withdrawn.members, "YES"));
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
    await respond(household.responseToken, allSay(household.members, "YES"));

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

    await respond(yes.responseToken, allSay(yes.members, "YES"));
    await respond(no.responseToken, allSay(no.members, "NO"));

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
    expect(onlyYes.body.summary.attendees.confirmed).toBe(1);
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
    const patels = await invitedHousehold(event.id, "The Patels", [
      "Asha",
      "Ravi",
    ]);
    const okonkwos = await invitedHousehold(event.id, "The Okonkwos", ["Ada"]);
    const novaks = await invitedHousehold(event.id, "The Novaks", ["Jana"]);

    await respond(patels.responseToken, allSay(patels.members, "YES"));
    await respond(okonkwos.responseToken, {
      ...allSay(okonkwos.members, "YES"),
      message: "Bringing a highchair.",
    });
    await respond(novaks.responseToken, allSay(novaks.members, "NO"));

    const byHousehold = await dashboard(event.id, host.token, "?q=patel");
    expect(byHousehold.body.households.map((h: any) => h.householdName)).toEqual([
      "The Patels",
    ]);

    // A guest name the host half-remembers, in a household named differently.
    // The names searched are the household's own members now, which is why
    // this works before anybody has typed anything.
    const byGuest = await dashboard(event.id, host.token, "?q=ada");
    expect(byGuest.body.households.map((h: any) => h.householdName)).toEqual([
      "The Okonkwos",
    ]);

    const byMessage = await dashboard(event.id, host.token, "?q=highchair");
    expect(byMessage.body.households).toHaveLength(1);

    const nothing = await dashboard(event.id, host.token, "?q=zzzz");
    expect(nothing.body.households).toHaveLength(0);
    expect(nothing.body.filter.matchedHouseholds).toBe(0);
    // Still three invited households, and three people confirmed: two Patels
    // and one Okonkwo.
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
    const invited = await invitedHousehold(event.id, "The Patels", [
      "Asha",
      "Ravi",
    ]);
    await respond(invited.responseToken, allSay(invited.members, "YES"));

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
    // The two shapes sit side by side on one screen, each saying which it is:
    // the guest's row is a number, the Patels' row is people.
    expect(adHoc.answerShape).toBe("PARTY_SIZE");
    expect(adHoc.partySize).toBe(3);
    expect(adHoc.attendance).toEqual([]);
    const listed = body.households.find((h: any) => !h.isAdHoc);
    expect(listed.answerShape).toBe("PER_MEMBER");
    expect(listed.partySize).toBeNull();
  });

  it("exports the guest list as CSV", async () => {
    const { host, event } = await hostWithEvent();
    const patels = await invitedHousehold(event.id, "The Patels", [
      "Asha",
      "Ravi",
      "Mira",
    ]);
    await invitedHousehold(event.id, "The Novaks");
    const [asha, ravi, mira] = patels.members;

    await respond(patels.responseToken, {
      attendance: [
        { memberId: asha.id, status: "YES" },
        { memberId: ravi.id, status: "YES" },
        { memberId: mira.id, status: "MAYBE" },
      ],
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
    /*
      Coming and Maybe are two columns because a household can be two people
      coming and one unsure (KAN-44). KAN-46 replaced the flat "Guests" list
      with "Members", which carries each person's own state, and added who is
      still to answer — a list of names cannot say who has not replied.
    */
    expect(lines[0]).toBe(
      "Household,Kind,Status,Answered,Coming,Maybe,Members,Not yet answered,Message,Last updated",
    );
    // One line per household, the unanswered one included.
    expect(lines).toHaveLength(3);

    const patelLine = lines.find((l) => l.includes("The Patels"))!;
    // Commas and quotes inside a field survive, so a spreadsheet reads the
    // same columns the host saw.
    expect(patelLine).toContain("Asha: YES; Ravi: YES; Mira: MAYBE");
    expect(patelLine).toContain('"Said ""yes"", with a comma"');
    expect(patelLine).toContain(",Listed,YES,3 of 3,2,1,");

    const novakLine = lines.find((l) => l.includes("The Novaks"))!;
    expect(novakLine).toContain(",PENDING,0 of 1,,,");
    expect(novakLine).toContain("The Novaks (one): not yet answered");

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

/**
 * KAN-46: the host's real question is "who have I not heard from", and since
 * KAN-44 the page can answer it by person. Every figure here is read from the
 * rows that exist now; there is nothing stored to keep in step.
 */
describe("the host dashboard, by person", () => {
  it("lists every member of a household with their own state, unanswered ones included", async () => {
    const { host, event } = await hostWithEvent();
    const patels = await invitedHousehold(event.id, "The Patels", [
      "Asha",
      "Ravi",
      "Mira",
      "Dev",
    ]);
    const [asha, ravi, mira] = patels.members;
    await respond(patels.responseToken, {
      attendance: [
        { memberId: asha.id, status: "YES" },
        { memberId: ravi.id, status: "NO" },
        { memberId: mira.id, status: "MAYBE" },
      ],
    });

    const { body } = await dashboard(event.id, host.token);
    const row = body.households[0];

    expect(row.members.map((m: any) => [m.name, m.status])).toEqual([
      ["Asha", "YES"],
      ["Ravi", "NO"],
      ["Mira", "MAYBE"],
      ["Dev", null],
    ]);
    expect(row.members[0].isPrimary).toBe(true);
    expect(row.unanswered).toEqual(["Dev"]);
    expect(row.completion).toBe("PARTIAL");
    expect(row.answeredMembers).toBe(3);
    expect(row.totalMembers).toBe(4);
  });

  it("tells a silent household, a partly answered one and a fully answered one apart", async () => {
    const { host, event } = await hostWithEvent();
    await invitedHousehold(event.id, "The Novaks", ["Jana", "Petr"]);
    const partly = await invitedHousehold(event.id, "The Patels", ["Asha", "Ravi"]);
    const whole = await invitedHousehold(event.id, "The Okonkwos", ["Ada", "Chidi"]);
    await respond(partly.responseToken, {
      attendance: [{ memberId: partly.members[0].id, status: "YES" }],
    });
    await respond(whole.responseToken, allSay(whole.members, "NO"));

    const { body } = await dashboard(event.id, host.token);
    const byName = Object.fromEntries(
      body.households.map((h: any) => [h.householdName, h]),
    );
    expect(byName["The Novaks"].completion).toBe("NONE");
    expect(byName["The Novaks"].unanswered).toEqual(["Jana", "Petr"]);
    expect(byName["The Patels"].completion).toBe("PARTIAL");
    expect(byName["The Okonkwos"].completion).toBe("ALL");
    expect(byName["The Okonkwos"].unanswered).toEqual([]);
  });

  it("counts the people still to hear from, apart from the households", async () => {
    const { host, event } = await hostWithEvent();
    await invitedHousehold(event.id, "The Novaks", ["Jana", "Petr"]);
    const partly = await invitedHousehold(event.id, "The Patels", ["Asha", "Ravi", "Mira"]);
    await respond(partly.responseToken, {
      attendance: [{ memberId: partly.members[0].id, status: "YES" }],
    });

    const { body } = await dashboard(event.id, host.token);
    // Two Novaks and two Patels, in two households — different numbers, said
    // separately.
    expect(body.awaiting).toEqual({ people: 4, households: 2, partlyAnswered: 1 });
    // Narrowing the view does not change it.
    const narrowed = await dashboard(event.id, host.token, "?q=novak");
    expect(narrowed.body.awaiting).toEqual({ people: 4, households: 2, partlyAnswered: 1 });
  });

  it("does not wait on a retired member who never answered, and still shows one who did", async () => {
    const { host, event } = await hostWithEvent();
    const patels = await invitedHousehold(event.id, "The Patels", ["Asha", "Ravi", "Mira"]);
    const [asha, ravi, mira] = patels.members;
    await respond(patels.responseToken, {
      attendance: [
        { memberId: asha.id, status: "YES" },
        { memberId: ravi.id, status: "YES" },
      ],
    });
    // Ravi is counted, so he is retired rather than deleted; Mira never
    // answered and is simply removed from the list.
    const retired = await removeMember(patels.family.id, ravi.id, patels.owner.id);
    expect(retired.ok).toBe(true);
    await removeMember(patels.family.id, mira.id, patels.owner.id);

    const { body } = await dashboard(event.id, host.token);
    const row = body.households[0];
    expect(row.members.map((m: any) => [m.name, m.status, m.retired])).toEqual([
      ["Asha", "YES", false],
      ["Ravi", "YES", true],
    ]);
    expect(row.unanswered).toEqual([]);
    expect(row.completion).toBe("ALL");
    expect(row.confirmed).toBe(2);
  });

  it("gives an unlisted guest no members and a typed party size, labelled as such", async () => {
    const { host, event } = await hostWithEvent();
    const generalLink = deriveToken(
      "event-general",
      event.id,
      event.generalLinkTokenVersion,
    );
    await respond(
      generalLink,
      { status: "YES", partySize: 3, householdName: "The Okonkwos" },
      "198.51.100.42",
    );

    const { body } = await dashboard(event.id, host.token);
    const row = body.households[0];
    expect(row.members).toEqual([]);
    expect(row.completion).toBe("UNLISTED");
    expect(row.unanswered).toEqual([]);
    expect(row.partySize).toBe(3);
    // An unlisted household is nobody the host is waiting on.
    expect(body.awaiting).toEqual({ people: 0, households: 0, partlyAnswered: 0 });
  });

  it("filters to the households that are partly answered", async () => {
    const { host, event } = await hostWithEvent();
    await invitedHousehold(event.id, "The Novaks", ["Jana", "Petr"]);
    const partly = await invitedHousehold(event.id, "The Patels", ["Asha", "Ravi"]);
    const whole = await invitedHousehold(event.id, "The Okonkwos", ["Ada"]);
    await respond(partly.responseToken, {
      attendance: [{ memberId: partly.members[0].id, status: "YES" }],
    });
    await respond(whole.responseToken, allSay(whole.members, "YES"));

    const only = await dashboard(event.id, host.token, "?status=PARTIAL");
    expect(only.status).toBe(200);
    expect(only.body.households.map((h: any) => h.householdName)).toEqual([
      "The Patels",
    ]);
    // Combined with another value it is a union, so the host can ask for
    // everybody they are still waiting on.
    const waiting = await dashboard(event.id, host.token, "?status=PENDING,PARTIAL");
    expect(waiting.body.households.map((h: any) => h.householdName)).toEqual([
      "The Novaks",
      "The Patels",
    ]);
  });

  it("finds a household by the name of a member who has not answered", async () => {
    const { host, event } = await hostWithEvent();
    await invitedHousehold(event.id, "The Novaks", ["Jana", "Petr"]);
    const { body } = await dashboard(event.id, host.token, "?q=petr");
    expect(body.households.map((h: any) => h.householdName)).toEqual(["The Novaks"]);
  });

  it("exports each member's own state, and who is still to answer", async () => {
    const { host, event } = await hostWithEvent();
    const patels = await invitedHousehold(event.id, "The Patels", ["Asha", "Ravi", "Mira"]);
    await respond(patels.responseToken, {
      attendance: [
        { memberId: patels.members[0].id, status: "YES" },
        { memberId: patels.members[1].id, status: "NO" },
      ],
    });
    const generalLink = deriveToken("event-general", event.id, event.generalLinkTokenVersion);
    await respond(
      generalLink,
      { status: "MAYBE", partySize: 2, householdName: "The Okonkwos" },
      "198.51.100.43",
    );

    const response = await callRoute(GET, {
      url: `/api/v1/events/${event.id}/dashboard?format=csv`,
      params: { id: event.id },
      token: host.token,
    });
    const lines = (await response.text()).trim().split("\n");
    expect(lines[0]).toBe(
      "Household,Kind,Status,Answered,Coming,Maybe,Members,Not yet answered,Message,Last updated",
    );
    const patelLine = lines.find((l) => l.includes("The Patels"))!;
    expect(patelLine).toContain("Asha: YES; Ravi: NO; Mira: not yet answered");
    expect(patelLine).toContain(",Listed,YES,2 of 3,1,0,");
    expect(patelLine).toContain(",Mira,");

    const guestLine = lines.find((l) => l.includes("The Okonkwos"))!;
    expect(guestLine).toContain(",Unlisted,MAYBE,");
    // Typed, and said to be: a party size, not a list of named people.
    expect(guestLine).toContain("party of 2 (typed by the guest)");
  });
});
