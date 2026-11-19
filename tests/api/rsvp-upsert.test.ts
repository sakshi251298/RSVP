import { describe, it, expect } from "vitest";
import { and, eq } from "drizzle-orm";
import { POST } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { getDb } from "@/db/client";
import { rsvps } from "@/db/schema";
import { callJson, buildRequest } from "../helpers/call";
import {
  createUser,
  createFamily,
  createEvent,
  createInvitation,
} from "../helpers/factories";

async function invited() {
  const host = await createUser();
  const guest = await createUser();
  const event = await createEvent(host.id);
  const family = await createFamily(guest.id);
  const { responseToken } = await createInvitation(event.id, family.id);
  // The response credential, not the view link: only the household's owner may
  // answer, and this is what they hold.
  return { event, family, token: responseToken };
}

async function countRsvps(eventId: string, familyId: string) {
  const rows = await getDb()
    .select({ id: rsvps.id })
    .from(rsvps)
    .where(and(eq(rsvps.eventId, eventId), eq(rsvps.familyId, familyId)));
  return rows.length;
}

describe("POST /api/v1/public/invitations/{token}/rsvp — one response per household", () => {
  it("records a household's answer", async () => {
    const { token } = await invited();

    const { status, body } = await callJson(POST, {
      url: `/api/v1/public/invitations/${token}/rsvp`,
      params: { token },
      json: { status: "YES", partySize: 4, message: "No peanuts please" },
      ip: "203.0.113.1",
    });

    expect(status).toBe(200);
    expect(body.status).toBe("YES");
    expect(body.partySize).toBe(4);
  });

  it("updates the existing answer instead of adding a second one", async () => {
    const { event, family, token } = await invited();

    await callJson(POST, {
      url: `/api/v1/public/invitations/${token}/rsvp`,
      params: { token },
      json: { status: "YES", partySize: 4 },
      ip: "203.0.113.2",
    });

    const second = await callJson(POST, {
      url: `/api/v1/public/invitations/${token}/rsvp`,
      params: { token },
      json: { status: "NO", partySize: 0 },
      ip: "203.0.113.2",
    });

    expect(second.status).toBe(200);
    expect(second.body.status).toBe("NO");
    expect(await countRsvps(event.id, family.id)).toBe(1);
  });

  // The reason this stack was chosen. The owner has the form open in two tabs
  // and both submit at the same moment: a read-then-write loses this race and
  // leaves the host with two contradictory rows. The upsert against
  // UNIQUE(event_id, family_id) cannot.
  it("collapses two simultaneous submissions into exactly one row", async () => {
    const { event, family, token } = await invited();

    const context = { params: Promise.resolve({ token }) };
    const [a, b] = await Promise.all([
      POST(
        buildRequest({
          url: `/api/v1/public/invitations/${token}/rsvp`,
          json: { status: "YES", partySize: 2 },
          ip: "203.0.113.3",
        }),
        context,
      ),
      POST(
        buildRequest({
          url: `/api/v1/public/invitations/${token}/rsvp`,
          json: { status: "YES", partySize: 5 },
          ip: "203.0.113.4",
        }),
        context,
      ),
    ]);

    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await countRsvps(event.id, family.id)).toBe(1);
  });

  it("refuses a token that matches no invitation", async () => {
    const { status } = await callJson(POST, {
      url: "/api/v1/public/invitations/nope/rsvp",
      params: { token: "nope" },
      json: { status: "YES", partySize: 1 },
      ip: "203.0.113.5",
    });

    expect(status).toBe(404);
  });
});
