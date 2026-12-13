import { describe, it, expect } from "vitest";
import { POST as createEvent } from "@/app/api/v1/events/route";
import { POST as createFamily } from "@/app/api/v1/families/route";
import { POST as addMember } from "@/app/api/v1/families/[id]/members/route";
import {
  GET as listInvitations,
  POST as inviteFamily,
} from "@/app/api/v1/events/[id]/invitations/route";
import { POST as submitRsvp } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { rsvps } from "@/db/schema";
import { callJson } from "../helpers/call";
import { createUser } from "../helpers/factories";

/**
 * A host invites one of their households to an event and gets back a private
 * link to share. Everything here goes through the same HTTP seam the rest of
 * the suite uses: real route handlers, real session lookup, real constraints.
 */

const eventPayload = {
  title: "Diwali at ours",
  startsAt: "2027-11-08T18:00:00.000Z",
  timezone: "America/Chicago",
  rsvpDeadline: "2027-11-01T05:00:00.000Z",
  maxPartySize: 8,
  status: "PUBLISHED",
};

async function host(overrides: Record<string, unknown> = {}) {
  const user = await createUser();
  const { body: event } = await callJson(createEvent, {
    url: "/api/v1/events",
    json: { ...eventPayload, ...overrides },
    token: user.token,
  });
  return { user, event };
}

async function familyOf(
  user: { token: string },
  name: string,
  members: Record<string, unknown>[] = [{ name: `${name} (one)` }],
) {
  const { body: family } = await callJson(createFamily, {
    url: "/api/v1/families",
    json: { name },
    token: user.token,
  });
  const added = [];
  for (const member of members) {
    const { body } = await callJson(addMember, {
      url: `/api/v1/families/${family.id}/members`,
      params: { id: family.id },
      json: member,
      token: user.token,
    });
    added.push(body as { id: string; name: string });
  }
  return Object.assign(family as { id: string; name: string }, {
    members: added,
  });
}

function invite(
  user: { token: string },
  eventId: string,
  familyId: string,
) {
  return callJson(inviteFamily, {
    url: `/api/v1/events/${eventId}/invitations`,
    params: { id: eventId },
    json: { familyId },
    token: user.token,
  });
}

describe("POST /api/v1/events/{id}/invitations — inviting a household", () => {
  it("creates an invitation for the household and returns its private link", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels");

    const { status, body } = await invite(user, event.id, family.id);

    expect(status).toBe(201);
    expect(body.id).toBeTruthy();
    expect(body.familyId).toBe(family.id);
    expect(body.familyName).toBe("The Patels");
    expect(body.eventId).toBe(event.id);
    expect(typeof body.invitationToken).toBe("string");
    expect(body.invitationToken.length).toBeGreaterThanOrEqual(32);
  });

  it("issues each member their own response token, none of them the view link", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels", [
      { name: "Asha" },
      { name: "Ravi" },
    ]);

    const { body } = await invite(user, event.id, family.id);

    /*
      Viewing and answering are different capabilities, and answering is now
      per person: every member of the household holds the invitation link, and
      each member holds a response credential of their own. The host holds
      none — `responseToken` is gone from this payload, because there is no
      such thing as the household's own answer to hold a credential for.
    */
    expect(body.responseToken).toBeUndefined();
    expect(body.memberLinks).toHaveLength(2);
    expect(body.memberLinks.map((l: any) => l.name)).toEqual(["Asha", "Ravi"]);
    for (const link of body.memberLinks) {
      expect(typeof link.responseToken).toBe("string");
      expect(link.responseToken).not.toBe(body.invitationToken);
    }
    // And the two members' credentials are different from each other, or one
    // guest could answer in the other's name.
    expect(body.memberLinks[0].responseToken).not.toBe(
      body.memberLinks[1].responseToken,
    );
    // Exactly one of them reaches the whole household.
    expect(body.memberLinks.filter((l: any) => l.isPrimary)).toHaveLength(1);
  });

  it("issues each household an unguessable link that leaks nothing", async () => {
    const { user, event } = await host();
    const tokens = new Set<string>();

    for (const name of ["A", "B", "C", "D", "E"]) {
      const family = await familyOf(user, `Household ${name}`);
      const { body } = await invite(user, event.id, family.id);
      tokens.add(body.invitationToken);

      expect(body.invitationToken).not.toContain(body.id);
      expect(body.invitationToken).not.toContain(family.id);
      expect(body.invitationToken).not.toContain(event.id);
      expect(body.invitationToken).toMatch(/^[A-Za-z0-9_-]+$/);
    }

    expect(tokens.size).toBe(5);
  });

  it("refuses an unauthenticated caller", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels");

    const { status } = await callJson(inviteFamily, {
      url: `/api/v1/events/${event.id}/invitations`,
      params: { id: event.id },
      json: { familyId: family.id },
    });

    expect(status).toBe(401);
  });

  it("rejects a request with no household", async () => {
    const { user, event } = await host();

    const { status } = await callJson(inviteFamily, {
      url: `/api/v1/events/${event.id}/invitations`,
      params: { id: event.id },
      json: {},
      token: user.token,
    });

    expect(status).toBe(422);
  });

  it("will not invite a household to another host's event", async () => {
    const { event } = await host();
    const stranger = await createUser();
    const theirFamily = await familyOf(stranger, "The Shahs");

    const { status } = await invite(stranger, event.id, theirFamily.id);

    expect(status).toBe(404);
  });

  it("will not invite a household the caller does not own", async () => {
    const { user, event } = await host();
    const stranger = await createUser();
    const notMine = await familyOf(stranger, "The Shahs");

    const { status } = await invite(user, event.id, notMine.id);

    // A host may only invite their own households. Accepting an arbitrary id
    // would let one host pull another host's guest list into their event.
    expect(status).toBe(404);
  });

  it("refuses invitations once the event is cancelled", async () => {
    const { user, event } = await host({ status: "CANCELLED" });
    const family = await familyOf(user, "The Patels");

    const { status, body } = await invite(user, event.id, family.id);

    expect(status).toBe(409);
    expect(body.error.code).toBe("EVENT_CANCELLED");
  });
});

describe("one invitation per household", () => {
  it("re-inviting the same household keeps one invitation and one link", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels");

    const first = await invite(user, event.id, family.id);
    const second = await invite(user, event.id, family.id);

    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
    // The link already in somebody's inbox must keep working.
    expect(second.body.invitationToken).toBe(first.body.invitationToken);

    const { body } = await callJson(listInvitations, {
      url: `/api/v1/events/${event.id}/invitations`,
      params: { id: event.id },
      token: user.token,
    });
    expect(body.invitations).toHaveLength(1);
  });
});

describe("re-sending an invitation", () => {
  it("moves the sent timestamp forward without changing the link", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels");

    const first = await invite(user, event.id, family.id);
    const second = await invite(user, event.id, family.id);

    expect(new Date(second.body.lastSentAt).getTime()).toBeGreaterThan(
      new Date(first.body.lastSentAt).getTime(),
    );
    expect(second.body.invitationToken).toBe(first.body.invitationToken);
  });
});

describe("who in the household can actually be reached", () => {
  it("reports the members who hold an email and those who do not", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels", [
      { name: "Asha", email: "asha@example.test" },
      { name: "Dev", email: "dev@example.test" },
      { name: "Mira" },
      { name: "Ravi", phone: "+15125550100" },
    ]);

    const { body } = await invite(user, event.id, family.id);

    expect(
      body.members.withEmail.map((m: { name: string }) => m.name).sort(),
    ).toEqual(["Asha", "Dev"]);
    // Children and relatives without an address are reported back to the host,
    // not silently dropped from the household.
    expect(
      body.members.withoutEmail.map((m: { name: string }) => m.name).sort(),
    ).toEqual(["Mira", "Ravi"]);
  });

  it("reports an empty household honestly rather than failing", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "Just me, unfilled", []);

    const { status, body } = await invite(user, event.id, family.id);

    expect(status).toBe(201);
    expect(body.members.withEmail).toEqual([]);
    expect(body.members.withoutEmail).toEqual([]);
    // Nobody to invite is nobody to issue a credential to. The host does not
    // get one in their place, which is the whole of this ticket in one line.
    expect(body.memberLinks).toEqual([]);
  });

  it("reports each household's own members, not the other household's", async () => {
    const { user, event } = await host();
    const patels = await familyOf(user, "The Patels", [
      { name: "Asha", email: "asha@example.test" },
    ]);
    const shahs = await familyOf(user, "The Shahs", [{ name: "Nikhil" }]);

    const a = await invite(user, event.id, patels.id);
    const b = await invite(user, event.id, shahs.id);

    expect(a.body.members.withEmail.map((m: { name: string }) => m.name)).toEqual([
      "Asha",
    ]);
    expect(a.body.members.withoutEmail).toEqual([]);
    expect(
      b.body.members.withoutEmail.map((m: { name: string }) => m.name),
    ).toEqual(["Nikhil"]);
  });
});

describe("one household cannot reach another household's invitation", () => {
  it("resolves each household's link to that household alone", async () => {
    const { user, event } = await host();
    const patels = await familyOf(user, "The Patels");
    const shahs = await familyOf(user, "The Shahs");

    const a = await invite(user, event.id, patels.id);
    const b = await invite(user, event.id, shahs.id);

    expect(a.body.invitationToken).not.toBe(b.body.invitationToken);

    // Observed through the public write path: the Shahs' response credential
    // must answer for the Shahs and must not be able to speak for the Patels.
    // There is no id in the request to point anywhere else with.
    const shahLink = b.body.memberLinks[0].responseToken;
    const submitted = await callJson(submitRsvp, {
      url: `/api/v1/public/invitations/${shahLink}/rsvp`,
      params: { token: shahLink },
      json: { status: "YES" },
    });
    expect(submitted.status).toBe(200);

    const rows = await getDb()
      .select({ familyId: rsvps.familyId })
      .from(rsvps)
      .where(eq(rsvps.id, submitted.body.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].familyId).toBe(shahs.id);
    expect(rows[0].familyId).not.toBe(patels.id);
  });

  it("refuses a link that was never issued", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels");
    await invite(user, event.id, family.id);

    const { status } = await callJson(submitRsvp, {
      url: "/api/v1/public/invitations/not-a-real-token/rsvp",
      params: { token: "not-a-real-token" },
      json: { status: "YES" },
    });

    expect(status).toBe(404);
  });

  it("keeps one household's link working across two events independently", async () => {
    const { user, event } = await host();
    const { body: second } = await callJson(createEvent, {
      url: "/api/v1/events",
      json: { ...eventPayload, title: "Holi" },
      token: user.token,
    });
    const family = await familyOf(user, "The Patels");

    const a = await invite(user, event.id, family.id);
    const b = await invite(user, second.id, family.id);

    // One household, two events, two invitations, two distinct links — the
    // family record is reused, the invitation is not.
    expect(a.body.id).not.toBe(b.body.id);
    expect(a.body.invitationToken).not.toBe(b.body.invitationToken);
    expect(a.body.familyId).toBe(b.body.familyId);
  });
});

describe("GET /api/v1/events/{id}/invitations — the host's guest list", () => {
  it("lists each invited household once", async () => {
    const { user, event } = await host();
    const patels = await familyOf(user, "The Patels");
    const shahs = await familyOf(user, "The Shahs");
    await invite(user, event.id, patels.id);
    await invite(user, event.id, shahs.id);

    const { status, body } = await callJson(listInvitations, {
      url: `/api/v1/events/${event.id}/invitations`,
      params: { id: event.id },
      token: user.token,
    });

    expect(status).toBe(200);
    expect(
      body.invitations.map((i: { familyName: string }) => i.familyName).sort(),
    ).toEqual(["The Patels", "The Shahs"]);
  });

  it("does not show another host's guest list", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels");
    await invite(user, event.id, family.id);
    const stranger = await createUser();

    const { status } = await callJson(listInvitations, {
      url: `/api/v1/events/${event.id}/invitations`,
      params: { id: event.id },
      token: stranger.token,
    });

    expect(status).toBe(404);
  });
});
