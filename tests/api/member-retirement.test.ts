import { describe, it, expect } from "vitest";
import { and, eq, isNotNull } from "drizzle-orm";
import { getDb } from "@/db/client";
import { invitations, rsvpAttendance, rsvpAttendees, rsvps } from "@/db/schema";
import { POST as createFamily } from "@/app/api/v1/families/route";
import { POST as addMember } from "@/app/api/v1/families/[id]/members/route";
import {
  PATCH as patchMember,
  DELETE as deleteMember,
} from "@/app/api/v1/families/[id]/members/[memberId]/route";
import { POST as submitRsvp } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { deriveToken } from "@/lib/tokens";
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
 * Since KAN-44 the first and usual link is `rsvp_attendance.family_member_id`,
 * which *is* that member's answer: it is keyed on the member, so for a listed
 * household the namesake problem no longer arises at all — there is no spelling
 * involved anywhere in the decision.
 *
 * `rsvp_attendees.family_member_id` is still read, and still matters. It is the
 * record for answers given before this ticket and for unlisted guests, who type
 * names because nobody listed them. Name-matching survives, as before, only as
 * a fallback for rows whose FK is null.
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

/** The household answers an event, naming its own people by id. */
async function answer(
  familyId: string,
  members: { id: string }[],
  ip: string,
) {
  const host = await createUser();
  const event = await createEvent(host.id);
  const { responseToken } = await createInvitation(event.id, familyId);
  const { status } = await callJson(submitRsvp, {
    url: `/api/v1/public/invitations/${responseToken}/rsvp`,
    params: { token: responseToken },
    json: {
      attendance: members.map((m) => ({ memberId: m.id, status: "YES" })),
    },
    ip,
  });
  expect(status).toBe(200);
  return { event, responseToken };
}

/**
 * An answer as it looked *before* KAN-44: a household row carrying a party size
 * and a list of typed attendee names. Written directly, because no code path
 * produces this shape for a listed household any more — which is the point.
 * These are the rows the migration leaves behind, and `removeMember` still has
 * to read them, or every household that answered before the change would find
 * its members hard-deletable.
 */
async function legacyAnswer(
  familyId: string,
  attendeeNames: { name: string; familyMemberId: string | null }[],
) {
  const host = await createUser();
  const event = await createEvent(host.id);
  const [invitation] = await getDb()
    .insert(invitations)
    .values({
      eventId: event.id,
      familyId,
      tokenVersion: 1,
      tokenHash: deriveToken("invitation", crypto.randomUUID(), 1),
      source: "HOST",
    })
    .returning();
  const [rsvp] = await getDb()
    .insert(rsvps)
    .values({
      eventId: event.id,
      familyId,
      invitationId: invitation.id,
      status: "YES",
      answerShape: "PARTY_SIZE",
      partySize: attendeeNames.length,
    })
    .returning();
  await getDb()
    .insert(rsvpAttendees)
    .values(
      attendeeNames.map((attendee, position) => ({
        rsvpId: rsvp.id,
        name: attendee.name,
        familyMemberId: attendee.familyMemberId,
        position,
      })),
    );
  return { event, rsvp };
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

    // The answer names the senior Ravi by id. Which of the two namesakes was
    // counted is not a question about spelling and never was.
    await answer(family.id, [senior], "203.0.113.41");

    // The junior Ravi was never counted and is an ordinary list mistake:
    // delete him.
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

    // Both Ravis came, and each said so in a row of their own.
    await answer(family.id, [senior, junior], "203.0.113.42");

    // One attendance row per member, under UNIQUE(event_id, family_member_id),
    // so neither is a free delete and neither is mistaken for the other.
    const linked = await getDb()
      .select({ id: rsvpAttendance.familyMemberId })
      .from(rsvpAttendance)
      .innerJoin(rsvps, eq(rsvps.id, rsvpAttendance.rsvpId))
      .where(
        and(eq(rsvps.familyId, family.id), isNotNull(rsvpAttendance.familyMemberId)),
      );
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

    await answer(family.id, [member], "203.0.113.43");

    // The host's list is corrected after the fact. An answer keyed on the
    // member's id survives a rename by construction — there is no spelling in
    // it to go stale.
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

  it("retires a member an older answer counted, under the old shape", async () => {
    const { user, family } = await household();
    const member = await addMemberTo(user, family.id, { name: "Asha Patel" });

    // An answer from before KAN-44, still carrying the FK.
    await legacyAnswer(family.id, [
      { name: "Asha Patel", familyMemberId: member.id },
    ]);

    const { body } = await remove(user, family.id, member.id);
    expect(body.outcome).toBe("DEACTIVATED");
  });

  it("falls back to the name for rows written before the FK was populated", async () => {
    const { user, family } = await household();
    const member = await addMemberTo(user, family.id, { name: "Asha Patel" });

    // Older still: the name is all the link there is. A row that knows which
    // member it means is never second-guessed by its spelling, which is what
    // makes scoping the fallback this way safe.
    await legacyAnswer(family.id, [
      { name: "Asha Patel", familyMemberId: null },
    ]);

    const { body } = await remove(user, family.id, member.id);
    expect(body.outcome).toBe("DEACTIVATED");
  });

  it("links nobody for an unlisted guest's typed name", async () => {
    const host = await createUser();
    const event = await createEvent(host.id);
    const general = deriveToken(
      "event-general",
      event.id,
      event.generalLinkTokenVersion,
    );

    // The general link is where names are still typed: nobody listed these
    // people, so there is no member for the row to point at and it must not
    // pretend there is.
    const { status, body } = await callJson(submitRsvp, {
      url: `/api/v1/public/invitations/${general}/rsvp`,
      params: { token: general },
      json: {
        status: "YES",
        partySize: 2,
        attendeeNames: ["Asha Patel", "Unlisted Cousin"],
        householdName: "The Patels",
      },
      ip: "203.0.113.45",
    });
    expect(status).toBe(200);

    const rows = await getDb()
      .select({
        name: rsvpAttendees.name,
        memberId: rsvpAttendees.familyMemberId,
      })
      .from(rsvpAttendees)
      .where(eq(rsvpAttendees.rsvpId, body.id));

    expect(rows.map((r) => [r.name, r.memberId])).toEqual([
      ["Asha Patel", null],
      ["Unlisted Cousin", null],
    ]);
  });

  /**
   * The other direction, and a stronger rule than the old one: a retired member
   * cannot be answered for at all. Under the old model a new answer simply
   * failed to *link* to them; now the attempt is refused, because an inactive
   * member is not somebody the household's main member may speak for.
   */
  it("refuses to answer for a retired member at all", async () => {
    const { user, family } = await household();
    const main = await addMemberTo(user, family.id, { name: "Asha Patel" });
    const member = await addMemberTo(user, family.id, { name: "Dev Patel" });

    await callJson(patchMember, {
      url: `/api/v1/families/${family.id}/members/${member.id}`,
      params: { id: family.id, memberId: member.id },
      method: "PATCH",
      json: { isActive: false },
      token: user.token,
    });

    const host = await createUser();
    const event = await createEvent(host.id);
    const { responseToken } = await createInvitation(event.id, family.id);
    const { status, body } = await callJson(submitRsvp, {
      url: `/api/v1/public/invitations/${responseToken}/rsvp`,
      params: { token: responseToken },
      json: {
        attendance: [
          { memberId: main.id, status: "YES" },
          { memberId: member.id, status: "YES" },
        ],
      },
      ip: "203.0.113.46",
    });

    expect(status).toBe(422);
    expect(body.error.code).toBe("MEMBER_NOT_IN_HOUSEHOLD");

    // And nothing was written: the whole submission is refused before the
    // transaction opens, so the active member's answer did not slip through.
    const rows = await getDb()
      .select({ id: rsvpAttendance.id })
      .from(rsvpAttendance)
      .where(eq(rsvpAttendance.eventId, event.id));
    expect(rows).toHaveLength(0);
  });

  /** A retired member's own link stops opening, too. */
  it("stops a retired member's credential from working", async () => {
    const { user, family } = await household();
    await addMemberTo(user, family.id, { name: "Asha Patel" });
    const member = await addMemberTo(user, family.id, { name: "Dev Patel" });

    const host = await createUser();
    const event = await createEvent(host.id);
    const { linkFor } = await createInvitation(event.id, family.id);
    const devsLink = linkFor(member.id)!;
    expect(devsLink).toBeTruthy();

    await callJson(patchMember, {
      url: `/api/v1/families/${family.id}/members/${member.id}`,
      params: { id: family.id, memberId: member.id },
      method: "PATCH",
      json: { isActive: false },
      token: user.token,
    });

    const { status } = await callJson(submitRsvp, {
      url: `/api/v1/public/invitations/${devsLink}/rsvp`,
      params: { token: devsLink },
      json: { status: "YES" },
      ip: "203.0.113.47",
    });
    expect(status).toBe(404);
  });
});
