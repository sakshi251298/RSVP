import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { familyMembers, invitations, rsvpTokens } from "@/db/schema";
import { POST as inviteFamily } from "@/app/api/v1/events/[id]/invitations/route";
import { DELETE as revokeInvitation } from "@/app/api/v1/events/[id]/invitations/[invId]/route";
import { resolveResponseToken } from "@/services/rsvp-response";
import { hashToken } from "@/lib/tokens";
import { callJson } from "../helpers/call";
import {
  createUser,
  createFamily,
  createFamilyMember,
  createEvent,
} from "../helpers/factories";

/**
 * Who holds a credential that can answer, and what it lets them answer for.
 *
 * This is the defect KAN-43 opens with, pinned. `families.owner_id` is whoever
 * created the household — the host, when a host builds households for their
 * guests — and the response credential used to go to them. Inviting The Patels
 * sent the host the link that answers and every Patel a link that could only
 * look. The guest could not answer their own invitation.
 *
 * So: one credential per member, none for the host, and what each one may set
 * is resolved from `is_primary` at lookup rather than from a second kind of
 * token.
 */

async function hostedHousehold(memberNames: string[]) {
  const host = await createUser({ displayName: "The Host" });
  const event = await createEvent(host.id, { title: "Diwali" });
  const family = await createFamily(host.id, { name: "The Patels" });
  const members = [];
  for (const name of memberNames) {
    members.push(
      await createFamilyMember(family.id, {
        name,
        // The first member added is the main member — `addMember` sets it, and
        // the factory follows the same rule.
      }),
    );
  }
  return { host, event, family, members };
}

function invite(
  host: { token: string },
  eventId: string,
  familyId: string,
): Promise<{ status: number; body: any }> {
  return callJson(inviteFamily, {
    url: `/api/v1/events/${eventId}/invitations`,
    params: { id: eventId },
    json: { familyId },
    token: host.token,
  });
}

describe("the response credential belongs to the member", () => {
  it("issues one to every member of the household and none to the host", async () => {
    const { host, event, family, members } = await hostedHousehold([
      "Sakshi",
      "Jay",
      "Aarav",
    ]);

    const { status, body } = await invite(host, event.id, family.id);
    expect(status).toBe(201);

    // One link per member, named, so the host can re-send one person's.
    expect(body.memberLinks.map((l: any) => l.name)).toEqual([
      "Sakshi",
      "Jay",
      "Aarav",
    ]);
    expect(new Set(body.memberLinks.map((l: any) => l.responseToken)).size).toBe(3);

    // Exactly one of them is the main member, and it is the first added.
    expect(body.memberLinks.filter((l: any) => l.isPrimary)).toHaveLength(1);
    expect(body.memberLinks.find((l: any) => l.isPrimary).memberId).toBe(
      members[0].id,
    );

    // Nothing in the database carries a credential for this household that is
    // not a member's. The host — the household's `owner_id` — holds none.
    const [invitation] = await getDb()
      .select()
      .from(invitations)
      .where(eq(invitations.id, body.id));
    const rows = await getDb()
      .select()
      .from(rsvpTokens)
      .where(eq(rsvpTokens.invitationId, invitation.id));
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.familyMemberId !== null)).toBe(true);
  });

  it("resolves each credential to the member it was minted for", async () => {
    const { host, event, family, members } = await hostedHousehold([
      "Sakshi",
      "Jay",
    ]);
    const { body } = await invite(host, event.id, family.id);

    const sakshi = body.memberLinks.find((l: any) => l.name === "Sakshi");
    const jay = body.memberLinks.find((l: any) => l.name === "Jay");

    const asSakshi = await resolveResponseToken(sakshi.responseToken);
    expect(asSakshi?.holder).toMatchObject({
      kind: "MEMBER",
      memberId: members[0].id,
      memberName: "Sakshi",
      // The scope comes from the flag on the member row, read now — not from
      // the token, which is why promoting somebody reissues nothing.
      isPrimary: true,
    });
    expect(asSakshi?.familyId).toBe(family.id);

    const asJay = await resolveResponseToken(jay.responseToken);
    expect(asJay?.holder).toMatchObject({
      kind: "MEMBER",
      memberId: members[1].id,
      isPrimary: false,
    });
  });

  it("follows the flag when the host moves it, with no link reissued", async () => {
    const { host, event, family, members } = await hostedHousehold([
      "Sakshi",
      "Jay",
    ]);
    const { body } = await invite(host, event.id, family.id);
    const jay = body.memberLinks.find((l: any) => l.name === "Jay");

    expect((await resolveResponseToken(jay.responseToken))?.holder).toMatchObject(
      { isPrimary: false },
    );

    await getDb()
      .update(familyMembers)
      .set({ isPrimary: false })
      .where(eq(familyMembers.id, members[0].id));
    await getDb()
      .update(familyMembers)
      .set({ isPrimary: true })
      .where(eq(familyMembers.id, members[1].id));

    // The same link in the same inbox, now carrying the main member's scope.
    expect((await resolveResponseToken(jay.responseToken))?.holder).toMatchObject(
      { isPrimary: true },
    );
  });

  it("reaches only the household its holder is in", async () => {
    const { host, event, family } = await hostedHousehold(["Sakshi"]);
    const other = await createFamily(host.id, { name: "The Okonkwos" });
    await createFamilyMember(other.id, { name: "Ada" });

    const first = await invite(host, event.id, family.id);
    const second = await invite(host, event.id, other.id);

    const patel = first.body.memberLinks[0].responseToken;
    const okonkwo = second.body.memberLinks[0].responseToken;

    // There is no way to address a household other than through a credential
    // minted for one of its own members, so this needs no ownership check in
    // the resolver — but it is the property everything else rests on.
    expect((await resolveResponseToken(patel))?.familyId).toBe(family.id);
    expect((await resolveResponseToken(okonkwo))?.familyId).toBe(other.id);
  });

  it("hands back the same links on a re-send, and one for a member added since", async () => {
    const { host, event, family } = await hostedHousehold(["Sakshi", "Jay"]);
    const first = await invite(host, event.id, family.id);

    const aarav = await createFamilyMember(family.id, { name: "Aarav" });
    const second = await invite(host, event.id, family.id);

    expect(second.status).toBe(200);

    // A link already sitting in an inbox must not stop working because the
    // host clicked the button again.
    const before = new Map(
      first.body.memberLinks.map((l: any) => [l.memberId, l.responseToken]),
    );
    for (const link of second.body.memberLinks) {
      if (before.has(link.memberId)) {
        expect(link.responseToken).toBe(before.get(link.memberId));
      }
    }

    // And the member who joined since has one of their own.
    const added = second.body.memberLinks.find(
      (l: any) => l.memberId === aarav.id,
    );
    expect(added).toBeTruthy();
    expect(added.isPrimary).toBe(false);
    expect((await resolveResponseToken(added.responseToken))?.holder).toMatchObject({
      memberId: aarav.id,
    });
  });

  it("stores no credential a database dump could use", async () => {
    const { host, event, family } = await hostedHousehold(["Sakshi"]);
    const { body } = await invite(host, event.id, family.id);
    const token = body.memberLinks[0].responseToken;

    const [row] = await getDb()
      .select()
      .from(rsvpTokens)
      .where(eq(rsvpTokens.tokenHash, hashToken(token)));

    expect(row).toBeTruthy();
    expect(Object.values(row)).not.toContain(token);
    expect(row.tokenVersion).toBe(1);
  });

  it("stops resolving every member's credential when the invitation is withdrawn", async () => {
    const { host, event, family } = await hostedHousehold(["Sakshi", "Jay"]);
    const { body } = await invite(host, event.id, family.id);
    const tokens = body.memberLinks.map((l: any) => l.responseToken);

    for (const token of tokens) {
      expect(await resolveResponseToken(token)).not.toBeNull();
    }

    const revoked = await callJson(revokeInvitation, {
      url: `/api/v1/events/${event.id}/invitations/${body.id}`,
      method: "DELETE",
      params: { id: event.id, invId: body.id },
      token: host.token,
    });
    expect(revoked.status).toBe(200);

    // One write on the invitation closes every door it opened — the member
    // credentials join through it precisely so that stays true.
    for (const token of tokens) {
      expect(await resolveResponseToken(token)).toBeNull();
    }
  });

  it("stops resolving a retired member's credential", async () => {
    const { host, event, family, members } = await hostedHousehold([
      "Sakshi",
      "Jay",
    ]);
    const { body } = await invite(host, event.id, family.id);
    const jay = body.memberLinks.find((l: any) => l.name === "Jay");

    await getDb()
      .update(familyMembers)
      .set({ isActive: false })
      .where(eq(familyMembers.id, members[1].id));

    // Retiring a member is the host saying they no longer count toward this
    // household. A link that still answered for them would contradict it.
    expect(await resolveResponseToken(jay.responseToken)).toBeNull();
    const sakshi = body.memberLinks.find((l: any) => l.name === "Sakshi");
    expect(await resolveResponseToken(sakshi.responseToken)).not.toBeNull();
  });

  it("issues nothing for a household with nobody in it yet", async () => {
    const host = await createUser();
    const event = await createEvent(host.id);
    const family = await createFamily(host.id, { name: "The Empties" });

    const { status, body } = await invite(host, event.id, family.id);

    // The invitation is real — the host may invite before listing anybody —
    // but there is nobody to hold a credential, and the host does not get one
    // in their place.
    expect(status).toBe(201);
    expect(body.memberLinks).toEqual([]);
    const rows = await getDb()
      .select()
      .from(rsvpTokens)
      .where(eq(rsvpTokens.invitationId, body.id));
    expect(rows).toEqual([]);
  });
});
