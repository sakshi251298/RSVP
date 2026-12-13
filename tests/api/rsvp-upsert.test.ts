import { describe, it, expect } from "vitest";
import { and, eq } from "drizzle-orm";
import { POST } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { getDb } from "@/db/client";
import { rsvpAttendance, rsvps } from "@/db/schema";
import { callJson, buildRequest } from "../helpers/call";
import {
  createUser,
  createFamily,
  createFamilyMember,
  createEvent,
  createInvitation,
} from "../helpers/factories";

async function invited() {
  const host = await createUser();
  const guest = await createUser();
  const event = await createEvent(host.id);
  const family = await createFamily(guest.id);
  const elsa = await createFamilyMember(family.id, { name: "Elsa" });
  const astrid = await createFamilyMember(family.id, { name: "Astrid" });
  const { responseToken, linkFor } = await createInvitation(event.id, family.id);
  // A response credential, not the view link: only a member of the household
  // may answer, and this is what the main member holds.
  return { event, family, elsa, astrid, token: responseToken, linkFor };
}

/**
 * The envelope rows. `UNIQUE(event_id, family_id)` still holds since KAN-44 —
 * the household row survives as the envelope that the per-person answers hang
 * off, and this count is what proves it.
 */
async function countRsvps(eventId: string, familyId: string) {
  const rows = await getDb()
    .select({ id: rsvps.id })
    .from(rsvps)
    .where(and(eq(rsvps.eventId, eventId), eq(rsvps.familyId, familyId)));
  return rows.length;
}

describe("POST /api/v1/public/invitations/{token}/rsvp — one response per household", () => {
  it("records a household's answer", async () => {
    const { token, elsa, astrid } = await invited();

    const { status, body } = await callJson(POST, {
      url: `/api/v1/public/invitations/${token}/rsvp`,
      params: { token },
      json: {
        attendance: [
          { memberId: elsa.id, status: "YES" },
          { memberId: astrid.id, status: "YES" },
        ],
        message: "No peanuts please",
      },
      ip: "203.0.113.1",
    });

    expect(status).toBe(200);
    expect(body.status).toBe("YES");
    expect(body.attendance).toHaveLength(2);
  });

  it("updates the existing answer instead of adding a second one", async () => {
    const { event, family, token, elsa } = await invited();

    await callJson(POST, {
      url: `/api/v1/public/invitations/${token}/rsvp`,
      params: { token },
      json: { attendance: [{ memberId: elsa.id, status: "YES" }] },
      ip: "203.0.113.2",
    });

    const second = await callJson(POST, {
      url: `/api/v1/public/invitations/${token}/rsvp`,
      params: { token },
      json: { attendance: [{ memberId: elsa.id, status: "NO" }] },
      ip: "203.0.113.2",
    });

    expect(second.status).toBe(200);
    expect(second.body.status).toBe("NO");
    expect(await countRsvps(event.id, family.id)).toBe(1);
    // And one row per person inside it, not one per submission.
    expect(second.body.attendance).toHaveLength(1);
  });

  /*
    The reason this stack was chosen, and it survives per-person attendance
    unchanged. A member has the form open in two tabs and both submit at the
    same moment: a read-then-write loses this race and leaves the host with two
    contradictory envelopes. The upsert against UNIQUE(event_id, family_id)
    cannot — and the row lock it takes is now also what makes two *different*
    members' submissions queue rather than interleave.
  */
  it("collapses two simultaneous submissions into exactly one row", async () => {
    const { event, family, token, elsa } = await invited();

    const context = { params: Promise.resolve({ token }) };
    const [a, b] = await Promise.all([
      POST(
        buildRequest({
          url: `/api/v1/public/invitations/${token}/rsvp`,
          json: { attendance: [{ memberId: elsa.id, status: "YES" }] },
          ip: "203.0.113.3",
        }),
        context,
      ),
      POST(
        buildRequest({
          url: `/api/v1/public/invitations/${token}/rsvp`,
          json: { attendance: [{ memberId: elsa.id, status: "MAYBE" }] },
          ip: "203.0.113.4",
        }),
        context,
      ),
    ]);

    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await countRsvps(event.id, family.id)).toBe(1);
    // One row for Elsa too, under UNIQUE(event_id, family_member_id): the same
    // guarantee one level down.
    const perPerson = await getDb()
      .select({ id: rsvpAttendance.id })
      .from(rsvpAttendance)
      .where(
        and(
          eq(rsvpAttendance.eventId, event.id),
          eq(rsvpAttendance.familyMemberId, elsa.id),
        ),
      );
    expect(perPerson).toHaveLength(1);
  });

  /**
   * The same race between two *different* people, which is the one the new
   * model makes possible: Elsa and Astrid answer at the same instant from two
   * different credentials. Both answers have to survive — the household ends
   * with two rows, not with whichever transaction committed last applied to
   * both.
   */
  it("keeps both answers when two members submit at the same moment", async () => {
    const { event, family, elsa, astrid, token, linkFor } = await invited();
    const astridToken = linkFor(astrid.id)!;

    const [a, b] = await Promise.all([
      POST(
        buildRequest({
          url: `/api/v1/public/invitations/${token}/rsvp`,
          json: { attendance: [{ memberId: elsa.id, status: "YES" }] },
          ip: "203.0.113.6",
        }),
        { params: Promise.resolve({ token }) },
      ),
      POST(
        buildRequest({
          url: `/api/v1/public/invitations/${astridToken}/rsvp`,
          json: { status: "MAYBE" },
          ip: "203.0.113.7",
        }),
        { params: Promise.resolve({ token: astridToken }) },
      ),
    ]);

    expect([a.status, b.status]).toEqual([200, 200]);
    expect(await countRsvps(event.id, family.id)).toBe(1);

    const rows = await getDb()
      .select({
        memberId: rsvpAttendance.familyMemberId,
        status: rsvpAttendance.status,
      })
      .from(rsvpAttendance)
      .where(eq(rsvpAttendance.eventId, event.id));
    expect(
      Object.fromEntries(rows.map((r) => [r.memberId, r.status])),
    ).toEqual({ [elsa.id]: "YES", [astrid.id]: "MAYBE" });

    // And the household's derived word accounts for both, whichever committed
    // second: it is recomputed from the whole set, not incremented.
    const [envelope] = await getDb()
      .select({ status: rsvps.status })
      .from(rsvps)
      .where(and(eq(rsvps.eventId, event.id), eq(rsvps.familyId, family.id)));
    expect(envelope.status).toBe("YES");
  });

  it("refuses a token that matches no invitation", async () => {
    const { status } = await callJson(POST, {
      url: "/api/v1/public/invitations/nope/rsvp",
      params: { token: "nope" },
      json: { status: "YES" },
      ip: "203.0.113.5",
    });

    expect(status).toBe(404);
  });
});
