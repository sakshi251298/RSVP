import { describe, it, expect } from "vitest";
import { GET } from "@/app/api/v1/public/invitations/[token]/route";
import { POST } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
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
  await createFamilyMember(family.id, { name: "Asha" });
  await createFamilyMember(family.id, { name: "Ravi" });
  const { token, responseToken } = await createInvitation(event.id, family.id);
  return { event, family, token, responseToken };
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

  it("shows the answer already on file to a household coming back", async () => {
    const { token, responseToken } = await invitedHousehold();
    // Answered by the owner, with the credential only the owner holds; read
    // back through the view link every member holds.
    await callJson(POST, {
      url: `/api/v1/public/invitations/${responseToken}/rsvp`,
      params: { token: responseToken },
      json: { status: "YES", partySize: 2, attendeeNames: ["Asha", "Ravi"], message: "Bringing laddu" },
      ip: nextIp(),
    });

    const { body } = await get(token);
    expect(body.currentResponse.status).toBe("YES");
    expect(body.currentResponse.partySize).toBe(2);
    expect(body.currentResponse.attendeeNames).toEqual(["Asha", "Ravi"]);
    expect(body.currentResponse.message).toBe("Bringing laddu");
  });

  // The order a guest types the names in is the order the host should read
  // them in, and all the rows are written in one statement sharing a single
  // timestamp — so the order has to be stored rather than inferred.
  it("keeps the attendee names in the order the guest gave them", async () => {
    const { token, responseToken } = await invitedHousehold();
    const names = ["Zubin", "Asha", "Mira", "Ravi"];
    await callJson(POST, {
      url: `/api/v1/public/invitations/${responseToken}/rsvp`,
      params: { token: responseToken },
      json: { status: "YES", partySize: 4, attendeeNames: names },
      ip: nextIp(),
    });

    expect((await get(token)).body.currentResponse.attendeeNames).toEqual(names);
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
