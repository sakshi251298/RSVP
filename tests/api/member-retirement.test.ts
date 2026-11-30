import { describe, it, expect } from "vitest";
import { and, eq, isNotNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { rsvpAttendees, rsvps } from "@/db/schema";
import { POST as createFamily } from "@/app/api/v1/families/route";
import { POST as addMember } from "@/app/api/v1/families/[id]/members/route";
import {
  PATCH as patchMember,
  DELETE as deleteMember,
} from "@/app/api/v1/families/[id]/members/[memberId]/route";
import { POST as submitRsvp } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { callJson } from "../helpers/call";
import { createUser, createEvent, createInvitation } from "../helpers/factories";

/**
 * Retirement is decided by identity, not by spelling.
 *
 * A household is exactly where names repeat — a father and a son both called
 * Ravi Patel is ordinary, not a corner case. Deciding "is this member named on
 * an RSVP?" by string-matching `family_members.name` against
 * `rsvp_attendees.name` is wrong in both directions: it retires a namesake who
 * was never counted, and it hard-deletes a member who was counted and has since
 * been renamed, rewriting what the host was told at the time.
 *
 * The link is the `rsvp_attendees.family_member_id` FK, populated at submit time
 * from the active members of the answering household. Name-matching survives
 * only as a fallback for rows written before the column was populated.
 */

async function household(name = "The Patels") {
  const user = await createUser();
  const { body } = await callJson(createFamily, {
    url: "/api/v1/families",
    json: { name },
    token: user.token,
  });
  return { user, family: body as { id: string } };
}

async function addMemberTo(
  user: { token: string },
  familyId: string,
  member: Record<string, unknown>,
) {
  const { body } = await callJson(addMember, {
    url: `/api/v1/families/${familyId}/members`,
    params: { id: familyId },
    json: member,
    token: user.token,
  });
  return body as { id: string; name: string };
}

async function answer(
  familyId: string,
  attendeeNames: string[],
  ip: string,
) {
  const host = await createUser();
  const event = await createEvent(host.id);
  const { responseToken } = await createInvitation(event.id, familyId);
  const { status } = await callJson(submitRsvp, {
    url: `/api/v1/public/invitations/${responseToken}/rsvp`,
    params: { token: responseToken },
    json: {
      status: "YES",
      partySize: attendeeNames.length,
      attendeeNames,
    },
    ip,
  });
  expect(status).toBe(200);
  return { event, responseToken };
}

function remove(
  user: { token: string },
  familyId: string,
  memberId: string,
) {
  return callJson(deleteMember, {
    url: `/api/v1/families/${familyId}/members/${memberId}`,
    params: { id: familyId, memberId },
    method: "DELETE",
    token: user.token,
  });
}

describe("member retirement is decided by identity, not by name", () => {
  it("retires only the namesake the RSVP actually counted", async () => {
    const { user, family } = await household();
    // Father and son, same name. The household lists both; the RSVP counts one.
    const senior = await addMemberTo(user, family.id, { name: "Ravi Patel" });
    const junior = await addMemberTo(user, family.id, { name: "Ravi Patel" });

    await answer(family.id, ["Ravi Patel"], "203.0.113.41");

    // One attendee row, so exactly one of the two namesakes is linked. The
    // other was never counted and is an ordinary list mistake: delete it.
    const other = await remove(user, family.id, junior.id);
    expect(other.status).toBe(200);
    expect(other.body.outcome).toBe("DELETED");

    const counted = await remove(user, family.id, senior.id);
    expect(counted.status).toBe(200);
    expect(counted.body.outcome).toBe("DEACTIVATED");
  });

  it("retires both namesakes when the RSVP counted both", async () => {
    const { user, family } = await household();
    const senior = await addMemberTo(user, family.id, { name: "Ravi Patel" });
    const junior = await addMemberTo(user, family.id, { name: "Ravi Patel" });

    // Two attendee rows with one spelling: both Ravis came.
    await answer(family.id, ["Ravi Patel", "Ravi Patel"], "203.0.113.42");

    // Each attendee row claims a distinct member, so neither is a free delete.
    const linked = await getDb()
      .select({ id: rsvpAttendees.familyMemberId })
      .from(rsvpAttendees)
      .innerJoin(rsvps, eq(rsvps.id, rsvpAttendees.rsvpId))
      .where(and(eq(rsvps.familyId, family.id), isNotNull(rsvpAttendees.familyMemberId)));
    expect(new Set(linked.map((r) => r.id))).toEqual(
      new Set([senior.id, junior.id]),
    );

    for (const member of [senior, junior]) {
      const { body } = await remove(user, family.id, member.id);
      expect(body.outcome).toBe("DEACTIVATED");
    }
  });

  it("still retires a member who was counted and has since been renamed", async () => {
    const { user, family } = await household();
    const member = await addMemberTo(user, family.id, { name: "Ravi Patel" });

    await answer(family.id, ["Ravi Patel"], "203.0.113.43");

    // The host's list is corrected after the fact. The historical RSVP keeps
    // the name it was given, so the spelling no longer matches the member row.
    const renamed = await callJson(patchMember, {
      url: `/api/v1/families/${family.id}/members/${member.id}`,
      params: { id: family.id, memberId: member.id },
      method: "PATCH",
      json: { name: "Ravi S Patel" },
      token: user.token,
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body.name).toBe("Ravi S Patel");

    // The RSVP still counted this person. Hard-deleting them would rewrite it.
    const { body } = await remove(user, family.id, member.id);
    expect(body.outcome).toBe("DEACTIVATED");
  });

  it("falls back to the name for rows written before the FK was populated", async () => {
    const { user, family } = await household();
    const member = await addMemberTo(user, family.id, { name: "Asha Patel" });

    await answer(family.id, ["Asha Patel"], "203.0.113.44");

    // Simulate a row from before the column was populated: the name is all the
    // link there is.
    await getDb()
      .update(rsvpAttendees)
      .set({ familyMemberId: null })
      .where(eq(rsvpAttendees.name, "Asha Patel"));

    const { body } = await remove(user, family.id, member.id);
    expect(body.outcome).toBe("DEACTIVATED");
  });

  it("links nobody for an attendee who is not a member of the household", async () => {
    const { user, family } = await household();
    await addMemberTo(user, family.id, { name: "Asha Patel" });

    // Households name people who are not on the member list — a plus-one, a
    // visiting cousin. Those rows carry no member id and must not crash.
    await answer(family.id, ["Asha Patel", "Unlisted Cousin"], "203.0.113.45");

    const rows = await getDb()
      .select({
        name: rsvpAttendees.name,
        memberId: rsvpAttendees.familyMemberId,
      })
      .from(rsvpAttendees)
      .innerJoin(rsvps, eq(rsvps.id, rsvpAttendees.rsvpId))
      .where(eq(rsvps.familyId, family.id));

    const cousin = rows.find((r) => r.name === "Unlisted Cousin");
    expect(cousin?.memberId).toBeNull();
    expect(rows.find((r) => r.name === "Asha Patel")?.memberId).toBeTruthy();
  });

  it("does not link a retired member to a new answer", async () => {
    const { user, family } = await household();
    const member = await addMemberTo(user, family.id, { name: "Dev Patel" });

    // Retire them explicitly, then answer naming the same spelling. An inactive
    // member is not a candidate: they are not counted toward future events.
    await callJson(patchMember, {
      url: `/api/v1/families/${family.id}/members/${member.id}`,
      params: { id: family.id, memberId: member.id },
      method: "PATCH",
      json: { isActive: false },
      token: user.token,
    });

    await answer(family.id, ["Dev Patel"], "203.0.113.46");

    const rows = await getDb()
      .select({ memberId: rsvpAttendees.familyMemberId })
      .from(rsvpAttendees)
      .innerJoin(rsvps, eq(rsvps.id, rsvpAttendees.rsvpId))
      .where(and(eq(rsvps.familyId, family.id), eq(rsvpAttendees.name, "Dev Patel")));

    expect(rows).toHaveLength(1);
    expect(rows[0].memberId).toBeNull();
  });
});
