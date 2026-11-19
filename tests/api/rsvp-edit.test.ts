import { describe, it, expect } from "vitest";
import { and, eq } from "drizzle-orm";
import { POST } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { GET as VIEW } from "@/app/api/v1/public/invitations/[token]/route";
import { GET as SHOW, PATCH } from "@/app/api/v1/public/rsvp/[token]/route";
import { getDb } from "@/db/client";
import { events, families, rsvps, rsvpTokens } from "@/db/schema";
import { deriveToken, hashToken } from "@/lib/tokens";
import { callJson } from "../helpers/call";
import {
  createUser,
  createEvent,
  createFamily,
  createFamilyMember,
  createInvitation,
} from "../helpers/factories";

/**
 * Coming back and changing your mind.
 *
 * The two credentials are kept apart throughout: the invitation link lets every
 * member of a household *read*, and the response token — the owner's alone —
 * is the only thing that writes.
 */

let ip = 0;
const nextIp = () => `198.51.100.${(ip += 1) % 250}`;

function post(token: string, body: unknown) {
  return callJson(POST, {
    url: `/api/v1/public/invitations/${token}/rsvp`,
    params: { token },
    json: body,
    ip: nextIp(),
  });
}

async function invited(overrides: Parameters<typeof createEvent>[1] = {}) {
  const host = await createUser();
  const owner = await createUser();
  const event = await createEvent(host.id, overrides);
  const family = await createFamily(owner.id);
  const { token, responseToken } = await createInvitation(event.id, family.id);
  return { event, family, token, responseToken };
}

async function generalLink(overrides: Parameters<typeof createEvent>[1] = {}) {
  const host = await createUser();
  const event = await createEvent(host.id, overrides);
  return {
    event,
    token: deriveToken("event-general", event.id, event.generalLinkTokenVersion),
  };
}

describe("a general-link guest who comes back with their response token", () => {
  it("changes the answer in their own household rather than starting a second one", async () => {
    const { event, token } = await generalLink();

    const first = await post(token, {
      status: "YES",
      partySize: 3,
      householdName: "The Okonkwo household",
    });
    expect(first.status).toBe(200);
    const responseToken: string = first.body.responseToken;
    expect(typeof responseToken).toBe("string");

    const second = await post(responseToken, { status: "NO" });
    expect(second.status).toBe(200);
    expect(second.body.status).toBe("NO");
    expect(second.body.partySize).toBe(0);

    const households = await getDb()
      .select({ id: families.id })
      .from(families)
      .where(eq(families.isAdHoc, true));
    expect(households).toHaveLength(1);

    const answers = await getDb()
      .select({ id: rsvps.id })
      .from(rsvps)
      .where(eq(rsvps.eventId, event.id));
    expect(answers).toHaveLength(1);
    expect(answers[0].id).toBe(first.body.id);
  });
});

describe("the invitation link admits reading, never answering", () => {
  it("refuses a submission made with the household's view link", async () => {
    const { family, token } = await invited();

    const { status, body } = await post(token, { status: "YES", partySize: 2 });

    expect(status).toBe(403);
    expect(body.error.code).toBe("VIEW_LINK_CANNOT_SUBMIT");

    const rows = await getDb()
      .select({ id: rsvps.id })
      .from(rsvps)
      .where(eq(rsvps.familyId, family.id));
    expect(rows).toHaveLength(0);
  });

  it("refuses to change an answer the owner already gave", async () => {
    const { token, responseToken } = await invited();
    expect((await post(responseToken, { status: "YES", partySize: 3 })).status).toBe(200);

    const attempt = await post(token, { status: "NO" });
    expect(attempt.status).toBe(403);

    const after = await callJson(VIEW, {
      url: `/api/v1/public/invitations/${token}`,
      params: { token },
    });
    expect(after.body.currentResponse.status).toBe("YES");
    expect(after.body.currentResponse.partySize).toBe(3);
  });

  it("still lets a member holding the view link read the event and the answer", async () => {
    const { family, token, responseToken } = await invited();
    await createFamilyMember(family.id, { name: "Younger sibling" });
    await post(responseToken, { status: "MAYBE" });

    const { status, body } = await callJson(VIEW, {
      url: `/api/v1/public/invitations/${token}`,
      params: { token },
    });

    expect(status).toBe(200);
    expect(body.event.title).toBeTruthy();
    expect(body.currentResponse.status).toBe("MAYBE");
    expect(body.householdMembers).toContain("Younger sibling");
  });
});

describe("GET /api/v1/public/rsvp/{token} — the answer, ready to edit", () => {
  it("shows the current answer and the event it answers", async () => {
    const { event, responseToken } = await invited();
    await post(responseToken, {
      status: "YES",
      partySize: 2,
      attendeeNames: ["Ada", "Grace"],
      message: "Bringing a cake",
    });

    const { status, body } = await callJson(SHOW, {
      url: `/api/v1/public/rsvp/${responseToken}`,
      params: { token: responseToken },
    });

    expect(status).toBe(200);
    expect(body.event.title).toBe(event.title);
    expect(body.currentResponse).toMatchObject({
      status: "YES",
      partySize: 2,
      message: "Bringing a cake",
      attendeeNames: ["Ada", "Grace"],
    });
  });

  it("shows no answer yet, rather than a 404, before the household has replied", async () => {
    const { responseToken } = await invited();

    const { status, body } = await callJson(SHOW, {
      url: `/api/v1/public/rsvp/${responseToken}`,
      params: { token: responseToken },
    });

    expect(status).toBe(200);
    expect(body.currentResponse).toBe(null);
  });

  it("refuses a token that matches nothing", async () => {
    const { status } = await callJson(SHOW, {
      url: "/api/v1/public/rsvp/nope",
      params: { token: "nope" },
    });
    expect(status).toBe(404);
  });

  it("refuses a household's view link — that one does not open the editor", async () => {
    const { token } = await invited();
    const { status } = await callJson(SHOW, {
      url: `/api/v1/public/rsvp/${token}`,
      params: { token },
    });
    expect(status).toBe(404);
  });
});

describe("PATCH /api/v1/public/rsvp/{token} — the household changes its mind", () => {
  function patch(token: string, body: unknown) {
    return callJson(PATCH, {
      url: `/api/v1/public/rsvp/${token}`,
      params: { token },
      json: body,
      method: "PATCH",
      ip: nextIp(),
    });
  }

  it("turns a YES into a NO without creating a second response", async () => {
    const { event, family, responseToken } = await invited();
    const first = await post(responseToken, {
      status: "YES",
      partySize: 4,
      attendeeNames: ["Ada", "Grace", "Alan", "Edsger"],
    });
    expect(first.status).toBe(200);

    const { status, body } = await patch(responseToken, { status: "NO" });

    expect(status).toBe(200);
    expect(body.status).toBe("NO");
    expect(body.partySize).toBe(0);
    expect(body.id).toBe(first.body.id);
    expect(body.attendees).toEqual([]);

    const rows = await getDb()
      .select({ id: rsvps.id })
      .from(rsvps)
      .where(and(eq(rsvps.eventId, event.id), eq(rsvps.familyId, family.id)));
    expect(rows).toHaveLength(1);
  });

  it("adjusts the party size and the names together", async () => {
    const { responseToken } = await invited();
    await post(responseToken, { status: "YES", partySize: 2, attendeeNames: ["Ada", "Grace"] });

    const { status, body } = await patch(responseToken, {
      status: "YES",
      partySize: 3,
      attendeeNames: ["Ada", "Grace", "Alan"],
    });

    expect(status).toBe(200);
    expect(body.partySize).toBe(3);
    expect(body.attendees).toEqual(["Ada", "Grace", "Alan"]);
  });

  it("holds an update to the same rules as the original answer", async () => {
    const { responseToken } = await invited({ maxPartySize: 4 });
    await post(responseToken, { status: "YES", partySize: 2 });

    const { status, body } = await patch(responseToken, { status: "YES", partySize: 9 });

    expect(status).toBe(422);
    expect(body.error.code).toBe("PARTY_SIZE_ABOVE_MAXIMUM");
  });

  it("refuses an update once the deadline has passed, and says why", async () => {
    const { event, responseToken } = await invited();
    await post(responseToken, { status: "YES", partySize: 2 });

    // The answer was given in time; the deadline arrives afterwards.
    await getDb()
      .update(events)
      .set({ rsvpDeadline: new Date(Date.now() - 60 * 60 * 1000) })
      .where(eq(events.id, event.id));

    const { status, body } = await patch(responseToken, { status: "NO" });

    expect(status).toBe(422);
    expect(body.error.code).toBe("DEADLINE_PASSED");
    expect(body.error.message).toMatch(/deadline/i);
  });

  it("leaves another household's answer alone", async () => {
    const host = await createUser();
    const event = await createEvent(host.id);
    const one = await createFamily((await createUser()).id, { name: "Household One" });
    const two = await createFamily((await createUser()).id, { name: "Household Two" });
    const first = await createInvitation(event.id, one.id);
    const second = await createInvitation(event.id, two.id);

    await post(first.responseToken, { status: "YES", partySize: 2 });
    await post(second.responseToken, { status: "YES", partySize: 5 });

    // The only household a token can address is its own: there is no id in the
    // request to point somewhere else.
    const shown = await callJson(SHOW, {
      url: `/api/v1/public/rsvp/${second.responseToken}`,
      params: { token: second.responseToken },
    });
    expect(shown.body.householdName).toBe("Household Two");
    expect(shown.body.currentResponse.partySize).toBe(5);

    await patch(second.responseToken, { status: "NO" });

    const [untouched] = await getDb()
      .select()
      .from(rsvps)
      .where(and(eq(rsvps.eventId, event.id), eq(rsvps.familyId, one.id)));
    expect(untouched.status).toBe("YES");
    expect(untouched.partySize).toBe(2);
  });

  it("stops working once the token is revoked", async () => {
    const { responseToken } = await invited();
    await post(responseToken, { status: "YES", partySize: 2 });

    await getDb()
      .update(rsvpTokens)
      .set({ revokedAt: new Date() })
      .where(eq(rsvpTokens.tokenHash, hashToken(responseToken)));

    expect((await patch(responseToken, { status: "NO" })).status).toBe(404);
    expect(
      (
        await callJson(SHOW, {
          url: `/api/v1/public/rsvp/${responseToken}`,
          params: { token: responseToken },
        })
      ).status,
    ).toBe(404);
  });

  it("stops working once the token is rotated, and the new one works", async () => {
    const { responseToken } = await invited();
    await post(responseToken, { status: "YES", partySize: 2 });

    const [row] = await getDb()
      .select()
      .from(rsvpTokens)
      .where(eq(rsvpTokens.tokenHash, hashToken(responseToken)));
    const rotated = deriveToken("rsvp", row.id, row.tokenVersion + 1);
    await getDb()
      .update(rsvpTokens)
      .set({ tokenVersion: row.tokenVersion + 1, tokenHash: hashToken(rotated) })
      .where(eq(rsvpTokens.id, row.id));

    expect((await patch(responseToken, { status: "NO" })).status).toBe(404);

    const { status, body } = await patch(rotated, { status: "NO" });
    expect(status).toBe(200);
    expect(body.status).toBe("NO");
  });

  it("puts no internal identifier or personal detail in the token itself", async () => {
    const { event, family, responseToken } = await invited();
    const { body } = await callJson(SHOW, {
      url: `/api/v1/public/rsvp/${responseToken}`,
      params: { token: responseToken },
    });

    for (const id of [event.id, family.id, event.hostId]) {
      expect(responseToken).not.toContain(id);
      expect(responseToken).not.toContain(id.replace(/-/g, ""));
    }
    // 32 bytes of HMAC output, base64url: opaque, and nothing is decodable
    // back out of it.
    expect(responseToken).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // Nor does the payload leak ids or the people behind them.
    const serialised = JSON.stringify(body);
    for (const id of [event.id, family.id, event.hostId]) {
      expect(serialised).not.toContain(id);
    }
  });
});
