import { describe, it, expect } from "vitest";
import { GET as listFamilies, POST as createFamily } from "@/app/api/v1/families/route";
import {
  GET as getFamily,
  PATCH as patchFamily,
  DELETE as deleteFamily,
} from "@/app/api/v1/families/[id]/route";
import { POST as addMember } from "@/app/api/v1/families/[id]/members/route";
import {
  PATCH as patchMember,
  DELETE as deleteMember,
} from "@/app/api/v1/families/[id]/members/[memberId]/route";
import { POST as submitRsvp } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { rsvpAttendance, rsvps } from "@/db/schema";
import { callJson } from "../helpers/call";
import {
  createUser,
  createEvent,
  createInvitation,
  createFamily as insertFamilyRow,
} from "../helpers/factories";

/** A household owned by a fresh user, created through the API like a user would. */
async function household(name = "The Patels") {
  const user = await createUser();
  const { body } = await callJson(createFamily, {
    url: "/api/v1/families",
    json: { name },
    token: user.token,
  });
  return { user, family: body as { id: string; name: string } };
}

async function addMemberTo(
  user: { token: string },
  familyId: string,
  member: Record<string, unknown>,
) {
  return callJson(addMember, {
    url: `/api/v1/families/${familyId}/members`,
    params: { id: familyId },
    json: member,
    token: user.token,
  });
}

describe("POST /api/v1/families — creating a household", () => {
  it("creates a family with a household name", async () => {
    const user = await createUser();

    const { status, body } = await callJson(createFamily, {
      url: "/api/v1/families",
      json: { name: "The Patels" },
      token: user.token,
    });

    expect(status).toBe(201);
    expect(body.name).toBe("The Patels");
    expect(body.id).toBeTruthy();
    expect(body.members).toEqual([]);
  });

  it("refuses an unauthenticated caller", async () => {
    const { status } = await callJson(createFamily, {
      url: "/api/v1/families",
      json: { name: "The Patels" },
    });

    expect(status).toBe(401);
  });

  it("rejects a family with no name", async () => {
    const user = await createUser();

    const { status } = await callJson(createFamily, {
      url: "/api/v1/families",
      json: { name: "   " },
      token: user.token,
    });

    expect(status).toBe(422);
  });
});

describe("GET /api/v1/families — listing households", () => {
  it("lists several families belonging to the caller", async () => {
    const user = await createUser();
    for (const name of ["My household", "My parents"]) {
      await callJson(createFamily, {
        url: "/api/v1/families",
        json: { name },
        token: user.token,
      });
    }

    const { status, body } = await callJson(listFamilies, {
      url: "/api/v1/families",
      token: user.token,
    });

    expect(status).toBe(200);
    expect(body.families.map((f: { name: string }) => f.name).sort()).toEqual([
      "My household",
      "My parents",
    ]);
  });

  it("does not list another user's families", async () => {
    const owner = await createUser();
    const other = await createUser();
    await callJson(createFamily, {
      url: "/api/v1/families",
      json: { name: "The Patels" },
      token: owner.token,
    });

    const { status, body } = await callJson(listFamilies, {
      url: "/api/v1/families",
      token: other.token,
    });

    expect(status).toBe(200);
    expect(body.families).toEqual([]);
  });
});

describe("POST /api/v1/families/{id}/members — adding people", () => {
  it("adds a member with name, email, phone and relationship", async () => {
    const { user, family } = await household();

    const { status, body } = await addMemberTo(user, family.id, {
      name: "Asha Patel",
      email: "asha@example.test",
      phone: "+1-555-0100",
      relationship: "spouse",
    });

    expect(status).toBe(201);
    expect(body).toMatchObject({
      name: "Asha Patel",
      email: "asha@example.test",
      phone: "+1-555-0100",
      relationship: "spouse",
      isActive: true,
    });
  });

  // The product reason this field is optional: children and relatives without
  // an address are exactly who the household unit exists to include.
  it("adds a member who has no email and counts them toward the household", async () => {
    const { user, family } = await household();

    const added = await addMemberTo(user, family.id, {
      name: "Mira Patel",
      relationship: "child",
    });

    expect(added.status).toBe(201);
    expect(added.body.email).toBeNull();

    const { body } = await callJson(getFamily, {
      url: `/api/v1/families/${family.id}`,
      params: { id: family.id },
      token: user.token,
    });

    expect(body.memberCount).toBe(1);
    expect(body.activeMemberCount).toBe(1);
    expect(body.members[0].name).toBe("Mira Patel");
  });

  it("rejects a member with no name", async () => {
    const { user, family } = await household();

    const { status } = await addMemberTo(user, family.id, { name: "" });

    expect(status).toBe(422);
  });

  it("rejects an email that is not an email", async () => {
    const { user, family } = await household();

    const { status } = await addMemberTo(user, family.id, {
      name: "Dev Patel",
      email: "not-an-address",
    });

    expect(status).toBe(422);
  });
});

describe("PATCH /api/v1/families/{id}/members/{memberId} — correcting details", () => {
  it("edits a member without rebuilding the family", async () => {
    const { user, family } = await household();
    const { body: member } = await addMemberTo(user, family.id, {
      name: "Dev Patell",
      phone: "+1-555-0100",
    });

    const { status, body } = await callJson(patchMember, {
      url: `/api/v1/families/${family.id}/members/${member.id}`,
      params: { id: family.id, memberId: member.id },
      method: "PATCH",
      json: { name: "Dev Patel", phone: "+1-555-0199" },
      token: user.token,
    });

    expect(status).toBe(200);
    expect(body).toMatchObject({ name: "Dev Patel", phone: "+1-555-0199" });

    const after = await callJson(getFamily, {
      url: `/api/v1/families/${family.id}`,
      params: { id: family.id },
      token: user.token,
    });
    expect(after.body.members[0].name).toBe("Dev Patel");
  });

  it("clears an email when asked to", async () => {
    const { user, family } = await household();
    const { body: member } = await addMemberTo(user, family.id, {
      name: "Ravi Patel",
      email: "ravi@example.test",
    });

    const { status, body } = await callJson(patchMember, {
      url: `/api/v1/families/${family.id}/members/${member.id}`,
      params: { id: family.id, memberId: member.id },
      method: "PATCH",
      json: { email: null },
      token: user.token,
    });

    expect(status).toBe(200);
    expect(body.email).toBeNull();
  });

  it("404s on a member of a family the caller does not own", async () => {
    const { user, family } = await household();
    const { body: member } = await addMemberTo(user, family.id, { name: "Asha" });
    const other = await createUser();

    const { status } = await callJson(patchMember, {
      url: `/api/v1/families/${family.id}/members/${member.id}`,
      params: { id: family.id, memberId: member.id },
      method: "PATCH",
      json: { name: "Hacked" },
      token: other.token,
    });

    expect(status).toBe(404);
  });
});

describe("PATCH/DELETE /api/v1/families/{id} — the household itself", () => {
  it("renames a family", async () => {
    const { user, family } = await household("The Patel's");

    const { status, body } = await callJson(patchFamily, {
      url: `/api/v1/families/${family.id}`,
      params: { id: family.id },
      method: "PATCH",
      json: { name: "The Patels" },
      token: user.token,
    });

    expect(status).toBe(200);
    expect(body.name).toBe("The Patels");
  });

  it("deletes a family and stops listing it", async () => {
    const { user, family } = await household();

    const { status } = await callJson(deleteFamily, {
      url: `/api/v1/families/${family.id}`,
      params: { id: family.id },
      method: "DELETE",
      token: user.token,
    });

    expect(status).toBe(204);

    const list = await callJson(listFamilies, {
      url: "/api/v1/families",
      token: user.token,
    });
    expect(list.body.families).toEqual([]);
  });
});

describe("DELETE /api/v1/families/{id}/members/{memberId} — removing vs retiring", () => {
  it("removes a member nobody has counted at an event", async () => {
    const { user, family } = await household();
    const { body: member } = await addMemberTo(user, family.id, {
      name: "Guest Who Never Came",
    });

    const { status, body } = await callJson(deleteMember, {
      url: `/api/v1/families/${family.id}/members/${member.id}`,
      params: { id: family.id, memberId: member.id },
      method: "DELETE",
      token: user.token,
    });

    expect(status).toBe(200);
    expect(body.outcome).toBe("DELETED");

    const after = await callJson(getFamily, {
      url: `/api/v1/families/${family.id}`,
      params: { id: family.id },
      token: user.token,
    });
    expect(after.body.members).toEqual([]);
    expect(after.body.memberCount).toBe(0);
  });

  // Hard-deleting a member an RSVP names rewrites what the host was told at the
  // time ("4 attending: Asha, Dev, Mira, Ravi"). The row is retired instead.
  it("deactivates rather than deletes a member an RSVP references", async () => {
    const { user, family } = await household();
    const { body: member } = await addMemberTo(user, family.id, {
      name: "Ravi Patel",
      email: "ravi@example.test",
    });

    const host = await createUser();
    const event = await createEvent(host.id);
    const { responseToken } = await createInvitation(event.id, family.id);
    // Ravi answers for himself. That row *is* his answer, so deleting him
    // outright would cascade it away and drop the host's headcount by one.
    await callJson(submitRsvp, {
      url: `/api/v1/public/invitations/${responseToken}/rsvp`,
      params: { token: responseToken },
      json: { attendance: [{ memberId: member.id, status: "YES" }] },
      ip: "203.0.113.20",
    });

    const { status, body } = await callJson(deleteMember, {
      url: `/api/v1/families/${family.id}/members/${member.id}`,
      params: { id: family.id, memberId: member.id },
      method: "DELETE",
      token: user.token,
    });

    expect(status).toBe(200);
    expect(body.outcome).toBe("DEACTIVATED");

    const after = await callJson(getFamily, {
      url: `/api/v1/families/${family.id}`,
      params: { id: family.id },
      token: user.token,
    });
    expect(after.body.members).toHaveLength(1);
    expect(after.body.members[0]).toMatchObject({
      name: "Ravi Patel",
      isActive: false,
    });
    expect(after.body.activeMemberCount).toBe(0);
    expect(after.body.memberCount).toBe(1);
  });

  it("leaves the historical response intelligible after deactivation", async () => {
    const { user, family } = await household();
    const { body: member } = await addMemberTo(user, family.id, { name: "Ravi Patel" });

    const host = await createUser();
    const event = await createEvent(host.id);
    const { responseToken } = await createInvitation(event.id, family.id);
    const submitted = await callJson(submitRsvp, {
      url: `/api/v1/public/invitations/${responseToken}/rsvp`,
      params: { token: responseToken },
      json: { attendance: [{ memberId: member.id, status: "YES" }] },
      ip: "203.0.113.21",
    });
    expect(submitted.status).toBeLessThan(300);

    await callJson(deleteMember, {
      url: `/api/v1/families/${family.id}/members/${member.id}`,
      params: { id: family.id, memberId: member.id },
      method: "DELETE",
      token: user.token,
    });

    /*
      The answer survives the retirement, which is the whole point of retiring
      rather than deleting: the host was told "1 attending: Ravi Patel" and
      that must stay true afterwards. Since KAN-44 the record is Ravi's own
      attendance row, which cascades on a hard delete and so must not see one.
    */
    const attendance = await getDb()
      .select({ status: rsvpAttendance.status })
      .from(rsvpAttendance)
      .where(eq(rsvpAttendance.familyMemberId, member.id));
    expect(attendance.map((a) => a.status)).toEqual(["YES"]);

    const [row] = await getDb()
      .select({ status: rsvps.status })
      .from(rsvps)
      .where(eq(rsvps.id, submitted.body.id));
    expect(row.status).toBe("YES");
  });

  /**
   * The other half of the rule, unchanged: a member nobody has ever counted is
   * a mistake in the list, and a mistake is deleted.
   */
  it("still deletes a member no answer anywhere references", async () => {
    const { user, family } = await household();
    const { body: member } = await addMemberTo(user, family.id, {
      name: "Dev Patel",
    });

    const host = await createUser();
    const event = await createEvent(host.id);
    await createInvitation(event.id, family.id);

    const { body } = await callJson(deleteMember, {
      url: `/api/v1/families/${family.id}/members/${member.id}`,
      params: { id: family.id, memberId: member.id },
      method: "DELETE",
      token: user.token,
    });
    expect(body.outcome).toBe("DELETED");
  });

  it("can mark a member inactive explicitly, without removing them", async () => {
    const { user, family } = await household();
    const { body: member } = await addMemberTo(user, family.id, { name: "Dev Patel" });

    const { status, body } = await callJson(patchMember, {
      url: `/api/v1/families/${family.id}/members/${member.id}`,
      params: { id: family.id, memberId: member.id },
      method: "PATCH",
      json: { isActive: false },
      token: user.token,
    });

    expect(status).toBe(200);
    expect(body.isActive).toBe(false);
  });
});

/**
 * Story 8 in the spec, and the one that cannot be proved by a UI that hides
 * things: a second user must be *refused*, through the API, by a real session
 * belonging to a real other user. Every route in the ticket is checked, because
 * an authorization hole is per-route, not per-feature.
 */
describe("a second user is refused another user's households", () => {
  it("refuses read, rename, delete, member-add, member-edit and member-remove", async () => {
    const { user: owner, family } = await household("The Patels");
    const { body: member } = await addMemberTo(owner, family.id, {
      name: "Asha Patel",
      email: "asha@example.test",
    });

    const intruder = await createUser();

    const attempts: { what: string; status: number }[] = [
      {
        what: "read the family",
        status: (
          await callJson(getFamily, {
            url: `/api/v1/families/${family.id}`,
            params: { id: family.id },
            token: intruder.token,
          })
        ).status,
      },
      {
        what: "rename the family",
        status: (
          await callJson(patchFamily, {
            url: `/api/v1/families/${family.id}`,
            params: { id: family.id },
            method: "PATCH",
            json: { name: "Mine now" },
            token: intruder.token,
          })
        ).status,
      },
      {
        what: "delete the family",
        status: (
          await callJson(deleteFamily, {
            url: `/api/v1/families/${family.id}`,
            params: { id: family.id },
            method: "DELETE",
            token: intruder.token,
          })
        ).status,
      },
      {
        what: "add a member",
        status: (await addMemberTo(intruder, family.id, { name: "Trojan" })).status,
      },
      {
        what: "edit a member",
        status: (
          await callJson(patchMember, {
            url: `/api/v1/families/${family.id}/members/${member.id}`,
            params: { id: family.id, memberId: member.id },
            method: "PATCH",
            json: { email: "intruder@example.test" },
            token: intruder.token,
          })
        ).status,
      },
      {
        what: "remove a member",
        status: (
          await callJson(deleteMember, {
            url: `/api/v1/families/${family.id}/members/${member.id}`,
            params: { id: family.id, memberId: member.id },
            method: "DELETE",
            token: intruder.token,
          })
        ).status,
      },
    ];

    expect(attempts).toEqual(
      attempts.map((a) => ({ what: a.what, status: 404 })),
    );

    // And nothing the intruder tried actually landed.
    const after = await callJson(getFamily, {
      url: `/api/v1/families/${family.id}`,
      params: { id: family.id },
      token: owner.token,
    });
    expect(after.status).toBe(200);
    expect(after.body.name).toBe("The Patels");
    expect(after.body.members).toHaveLength(1);
    expect(after.body.members[0].email).toBe("asha@example.test");
  });

  it("refuses every route to a caller with no session at all", async () => {
    const { family } = await household();

    const statuses = [
      (await callJson(listFamilies, { url: "/api/v1/families" })).status,
      (
        await callJson(getFamily, {
          url: `/api/v1/families/${family.id}`,
          params: { id: family.id },
        })
      ).status,
      (
        await callJson(addMember, {
          url: `/api/v1/families/${family.id}/members`,
          params: { id: family.id },
          json: { name: "Nobody" },
        })
      ).status,
    ];

    expect(statuses).toEqual([401, 401, 401]);
  });
});

describe("one family, many events", () => {
  // Story 9 and 10: the household is a standalone row. Inviting it to three
  // events must not create three households, and the owner can see where it has
  // already been invited.
  it("reuses one household across events and reports where it was invited", async () => {
    const { user, family } = await household("The Patels");
    await addMemberTo(user, family.id, { name: "Asha Patel" });
    await addMemberTo(user, family.id, { name: "Mira Patel" });

    const host = await createUser();
    const titles = ["Diwali dinner", "Housewarming", "Picnic"];
    for (const title of titles) {
      const event = await createEvent(host.id, { title });
      await createInvitation(event.id, family.id);
    }

    const list = await callJson(listFamilies, {
      url: "/api/v1/families",
      token: user.token,
    });
    expect(list.body.families).toHaveLength(1);

    const detail = await callJson(getFamily, {
      url: `/api/v1/families/${family.id}`,
      params: { id: family.id },
      token: user.token,
    });
    expect(detail.body.invitedEvents.map((e: { title: string }) => e.title)).toEqual(
      [...titles].sort(),
    );
    expect(detail.body.memberCount).toBe(2);
  });

  it("does not list ad-hoc households created by general-link guests", async () => {
    const user = await createUser();
    await callJson(createFamily, {
      url: "/api/v1/families",
      json: { name: "The Patels" },
      token: user.token,
    });
    await insertFamilyRow(user.id, { name: "Walk-in guest", isAdHoc: true });

    const { body } = await callJson(listFamilies, {
      url: "/api/v1/families",
      token: user.token,
    });

    expect(body.families.map((f: { name: string }) => f.name)).toEqual([
      "The Patels",
    ]);
  });
});
