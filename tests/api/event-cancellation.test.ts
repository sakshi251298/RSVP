import { describe, it, expect } from "vitest";
import { PATCH as UPDATE_EVENT } from "@/app/api/v1/events/[id]/route";
import { POST as INVITE } from "@/app/api/v1/events/[id]/invitations/route";
import { POST as SUBMIT } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { PATCH as EDIT_RESPONSE } from "@/app/api/v1/public/rsvp/[token]/route";
import { generalLinkTokenFor } from "@/services/events";
import { callJson } from "../helpers/call";
import {
  createUser,
  createFamily,
  createFamilyMember,
  createEvent,
  createInvitation,
} from "../helpers/factories";

/**
 * Cancelling, and what a cancelled event refuses. The refusals already lived in
 * the validation rules; until now nothing could reach them except a factory
 * writing the status directly, which is no proof at all. These go through the
 * host's own endpoint.
 */
async function scenario() {
  const host = await createUser();
  const guest = await createUser();
  const event = await createEvent(host.id, { title: "Diwali at the Patels" });
  const family = await createFamily(guest.id, { name: "The Patels" });
  // Somebody has to be in the household for anybody to hold a credential.
  const asha = await createFamilyMember(family.id, { name: "Asha" });
  const invited = await createInvitation(event.id, family.id);
  const uninvited = await createFamily(host.id, { name: "The Novaks" });
  return { host, event, family, asha, invited, uninvited };
}

const patchEvent = (
  eventId: string,
  body: Record<string, unknown>,
  sessionToken?: string,
) =>
  callJson(UPDATE_EVENT, {
    url: `/api/v1/events/${eventId}`,
    method: "PATCH",
    params: { id: eventId },
    json: body,
    token: sessionToken,
  });

describe("cancelling an event", () => {
  it("records the cancellation for the host", async () => {
    const { host, event } = await scenario();

    const result = await patchEvent(
      event.id,
      { status: "CANCELLED" },
      host.token,
    );
    expect(result.status).toBe(200);
    expect(result.body.status).toBe("CANCELLED");
  });

  it("refuses new invitations", async () => {
    const { host, event, uninvited } = await scenario();

    await patchEvent(event.id, { status: "CANCELLED" }, host.token);

    const invite = await callJson(INVITE, {
      url: `/api/v1/events/${event.id}/invitations`,
      method: "POST",
      params: { id: event.id },
      json: { familyId: uninvited.id },
      token: host.token,
    });
    expect(invite.status).toBe(409);
    expect(invite.body.error.code).toBe("EVENT_CANCELLED");
  });

  it("refuses a first answer, from either public link", async () => {
    const { host, event, invited } = await scenario();
    const generalLink = generalLinkTokenFor(event)!;

    await patchEvent(event.id, { status: "CANCELLED" }, host.token);

    const fromInvitation = await callJson(SUBMIT, {
      url: `/api/v1/public/invitations/${invited.responseToken}/rsvp`,
      method: "POST",
      params: { token: invited.responseToken },
      json: { status: "YES" },
      ip: "203.0.113.60",
    });
    expect(fromInvitation.status).toBe(422);
    expect(fromInvitation.body.error.code).toBe("EVENT_CANCELLED");

    const fromGeneralLink = await callJson(SUBMIT, {
      url: `/api/v1/public/invitations/${generalLink}/rsvp`,
      method: "POST",
      params: { token: generalLink },
      json: { status: "YES", partySize: 2, householdName: "The Walkers" },
      ip: "203.0.113.61",
    });
    expect(fromGeneralLink.status).toBe(422);
    expect(fromGeneralLink.body.error.code).toBe("EVENT_CANCELLED");
  });

  it("refuses a change to an answer already given", async () => {
    const { host, event, invited } = await scenario();

    const first = await callJson(SUBMIT, {
      url: `/api/v1/public/invitations/${invited.responseToken}/rsvp`,
      method: "POST",
      params: { token: invited.responseToken },
      json: { status: "YES" },
      ip: "203.0.113.62",
    });
    expect(first.status).toBe(200);

    await patchEvent(event.id, { status: "CANCELLED" }, host.token);

    const changed = await callJson(EDIT_RESPONSE, {
      url: `/api/v1/public/rsvp/${invited.responseToken}`,
      method: "PATCH",
      params: { token: invited.responseToken },
      json: { status: "NO", partySize: 0 },
      ip: "203.0.113.63",
    });
    expect(changed.status).toBe(422);
    expect(changed.body.error.code).toBe("EVENT_CANCELLED");
  });

  it("is the host's alone, and validates what it is given", async () => {
    const { host, event } = await scenario();
    const stranger = await createUser();

    expect((await patchEvent(event.id, { status: "CANCELLED" })).status).toBe(
      401,
    );
    expect(
      (await patchEvent(event.id, { status: "CANCELLED" }, stranger.token))
        .status,
    ).toBe(404);
    expect(
      (await patchEvent(event.id, { status: "ABANDONED" }, host.token)).status,
    ).toBe(422);

    // None of those changed anything.
    const still = await patchEvent(event.id, {}, host.token);
    expect(still.status).toBe(200);
    expect(still.body.status).toBe("PUBLISHED");
  });

  it("lets the host put a cancelled event back on, and takes answers again", async () => {
    const { host, event, invited } = await scenario();

    await patchEvent(event.id, { status: "CANCELLED" }, host.token);
    const back = await patchEvent(
      event.id,
      { status: "PUBLISHED", title: "Diwali at the Patels (back on)" },
      host.token,
    );
    expect(back.status).toBe(200);
    expect(back.body.title).toBe("Diwali at the Patels (back on)");

    const answer = await callJson(SUBMIT, {
      url: `/api/v1/public/invitations/${invited.responseToken}/rsvp`,
      method: "POST",
      params: { token: invited.responseToken },
      json: { status: "YES" },
      ip: "203.0.113.64",
    });
    expect(answer.status).toBe(200);
  });
});
