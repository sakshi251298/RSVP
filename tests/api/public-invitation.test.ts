import { describe, it, expect } from "vitest";
import { GET } from "@/app/api/v1/public/invitations/[token]/route";
import { POST } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { GET as SHOW } from "@/app/api/v1/public/rsvp/[token]/route";
import { deriveToken } from "@/lib/tokens";
import { callJson } from "../helpers/call";
import {
  createUser,
  createFamily,
  createFamilyMember,
  createEvent,
  createInvitation,
} from "../helpers/factories";

/**
 * What a guest can read with nothing but the link. No account, no session
 * header — the whole point of the page.
 */

let ip = 0;
const nextIp = () => `198.51.100.${100 + ((ip += 1) % 150)}`;

const get = (token: string) =>
  callJson(GET, {
    url: `/api/v1/public/invitations/${token}`,
    params: { token },
    ip: nextIp(),
  });

async function invitedHousehold() {
  const host = await createUser();
  const guest = await createUser();
  const event = await createEvent(host.id, {
    title: "Diwali at the Patels",
    description: "Food from 6, fireworks at 8.",
    location: "41 Linden Street",
    startsAt: new Date("2027-11-08T00:00:00Z"),
    timezone: "America/Chicago",
    rsvpDeadline: new Date("2027-11-01T05:00:00Z"),
    maxPartySize: 8,
  });
  const family = await createFamily(guest.id, { name: "The Patels" });
  const asha = await createFamilyMember(family.id, { name: "Asha" });
  const ravi = await createFamilyMember(family.id, { name: "Ravi" });
  const { token, responseToken } = await createInvitation(event.id, family.id);
  // Asha is the household's main member, so `responseToken` is hers and it
  // reaches Ravi as well.
  return { event, family, asha, ravi, token, responseToken };
}

describe("GET /api/v1/public/invitations/{token}", () => {
  it("shows the event without requiring an account", async () => {
    const { token } = await invitedHousehold();
    const { status, body } = await get(token);

    expect(status).toBe(200);
    expect(body.event.title).toBe("Diwali at the Patels");
    expect(body.event.description).toBe("Food from 6, fireworks at 8.");
    expect(body.event.location).toBe("41 Linden Street");
    expect(body.event.timezone).toBe("America/Chicago");
    expect(body.event.startsAt).toBeTruthy();
    expect(body.event.rsvpDeadline).toBeTruthy();
    expect(body.event.maxPartySize).toBe(8);
  });

  it("names the household and its members, so the form can pre-fill them", async () => {
    const { token } = await invitedHousehold();
    const { body } = await get(token);

    expect(body.householdName).toBe("The Patels");
    expect(body.householdMembers).toEqual(["Asha", "Ravi"]);
  });

  it("shows the answers already on file to a household coming back", async () => {
    const { token, responseToken, asha, ravi } = await invitedHousehold();
    // Answered with Asha's credential, which reaches the household; read back
    // through the view link every member holds.
    await callJson(POST, {
      url: `/api/v1/public/invitations/${responseToken}/rsvp`,
      params: { token: responseToken },
      json: {
        attendance: [
          { memberId: asha.id, status: "YES" },
          { memberId: ravi.id, status: "MAYBE" },
        ],
        message: "Bringing laddu",
      },
      ip: nextIp(),
    });

    const { body } = await get(token);
    expect(body.answerShape).toBe("PER_MEMBER");
    expect(body.currentResponse.status).toBe("YES");
    expect(body.currentResponse.message).toBe("Bringing laddu");
    // Per person, in the order the household lists them — which is what a
    // member coming back needs to see before they change their own.
    expect(
      body.members.map((m: { name: string; status: string | null }) => [
        m.name,
        m.status,
      ]),
    ).toEqual([
      ["Asha", "YES"],
      ["Ravi", "MAYBE"],
    ]);
  });

  it("shows a member with no answer yet as unanswered, not as a no", async () => {
    const { token, responseToken, asha } = await invitedHousehold();
    await callJson(POST, {
      url: `/api/v1/public/invitations/${responseToken}/rsvp`,
      params: { token: responseToken },
      json: { attendance: [{ memberId: asha.id, status: "YES" }] },
      ip: nextIp(),
    });

    const { body } = await get(token);
    // There is no fourth status: a member with no row has not answered, and
    // that is a different thing from having declined.
    expect(
      body.members.map((m: { name: string; status: string | null }) => [
        m.name,
        m.status,
      ]),
    ).toEqual([
      ["Asha", "YES"],
      ["Ravi", null],
    ]);
  });

  /*
    The order a guest types the names in is the order the host should read them
    in, and all the rows are written in one statement sharing a single
    timestamp — so the order has to be stored rather than inferred. This is now
    the general link's business alone: it is the only place anybody types
    names, because a listed household's people are already named.
  */
  it("keeps a general-link guest's attendee names in the order they gave them", async () => {
    const host = await createUser();
    const event = await createEvent(host.id);
    const general = deriveToken(
      "event-general",
      event.id,
      event.generalLinkTokenVersion,
    );
    const names = ["Zubin", "Asha", "Mira", "Ravi"];
    const { body: answered } = await callJson(POST, {
      url: `/api/v1/public/invitations/${general}/rsvp`,
      params: { token: general },
      json: { status: "YES", partySize: 4, attendeeNames: names },
      ip: nextIp(),
    });

    // Read back through the credential the guest was handed, which is the only
    // link they have: nobody listed them, so there is no household view link.
    const { body } = await callJson(SHOW, {
      url: `/api/v1/public/rsvp/${answered.responseToken}`,
      params: { token: answered.responseToken },
    });
    expect(body.answerShape).toBe("PARTY_SIZE");
    expect(body.currentResponse.attendeeNames).toEqual(names);
  });

  /**
   * The view link and the response credential are different capabilities, and
   * this is the endpoint where blurring them would be easiest. Every member of
   * the household holds the link below; only the owner holds the token that
   * authorizes an answer, so the token must not come back through it.
   */
  it("never hands the response token to a holder of the view link", async () => {
    const { token } = await invitedHousehold();
    const { body } = await get(token);

    expect(JSON.stringify(body)).not.toContain("responseToken");
  });

  it("keeps the host and the rest of the guest list out of it", async () => {
    const { token, event } = await invitedHousehold();
    const serialised = JSON.stringify((await get(token)).body);

    expect(serialised).not.toContain(event.hostId);
    expect(serialised).not.toContain("generalLink");
  });

  it("opens on the event's general link, with no household yet", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { title: "Block party" });
    const token = deriveToken(
      "event-general",
      event.id,
      event.generalLinkTokenVersion,
    );

    const { status, body } = await get(token);
    expect(status).toBe(200);
    expect(body.event.title).toBe("Block party");
    expect(body.householdName).toBe(null);
    expect(body.householdMembers).toEqual([]);
    expect(body.currentResponse).toBe(null);
  });

  it("refuses a token that matches nothing", async () => {
    expect((await get("not-a-real-token")).status).toBe(404);
  });
});
