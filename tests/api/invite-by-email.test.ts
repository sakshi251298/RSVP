import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { families } from "@/db/schema";
import { MAX_ADDRESSES, inviteByEmail } from "@/services/invite-by-email";
import { listFamilies, renameFamily, addMember } from "@/services/families";
import { listInvitations } from "@/services/invitations";
import { outbox } from "../setup";
import {
  createUser,
  createEvent,
  createFamily,
  createFamilyMember,
} from "../helpers/factories";

/**
 * KAN-41. A host with an address and nothing else invites somebody.
 *
 * The seam is the service, not the route: `inviteByEmail` is where the whole
 * decision lives — parse, match or create, invite — and it is the thing the
 * server action and any future API endpoint both call. Tested against the real
 * database because every claim here is about rows: that no second household
 * appears, that the one that does is the host's own, that the invitation is
 * the same kind of invitation a tick-box makes.
 */

async function host() {
  const user = await createUser({ email: "host@example.test" });
  const event = await createEvent(user.id, { title: "Diwali at ours" });
  return { user, event };
}

/** Every household row this owner has, ad-hoc ones included. */
async function householdsOf(ownerId: string) {
  return getDb().select().from(families).where(eq(families.ownerId, ownerId));
}

describe("inviting by email address", () => {
  it("turns one address into a one-person household of the host's, invited", async () => {
    const { user, event } = await host();

    const result = await inviteByEmail(event.id, user.id, "sam@example.test");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.results).toEqual([
      {
        address: "sam@example.test",
        outcome: "CREATED",
        familyId: expect.any(String),
        familyName: "sam's household",
      },
    ]);

    const rows = await householdsOf(user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0].isAdHoc).toBe(false);
    expect(rows[0].name).toBe("sam's household");

    const guests = await listInvitations(event.id, user.id);
    expect(guests.ok).toBe(true);
    if (!guests.ok) return;
    expect(guests.value).toHaveLength(1);
    expect(guests.value[0].familyId).toBe(rows[0].id);
    expect(guests.value[0].members.withEmail.map((m) => m.email)).toEqual([
      "sam@example.test",
    ]);

    /*
      The invitation was sent, not merely recorded — and it went out exactly as
      a tick-box household's does. Since KAN-44 that means one message, to the
      one person invited, carrying that person's own response credential. The
      host gets nothing: owner and host are the same account for every
      household a host builds, which is precisely why mailing the owner used to
      mean mailing the host and leaving sam unable to answer. That sameness
      across the two entry points is still the point of this feature — nothing
      downstream needs to know these arrived differently.
    */
    expect(outbox.sent.map((m) => m.to).sort()).toEqual(["sam@example.test"]);
    expect(guests.value[0].memberLinks.map((l) => l.email)).toEqual([
      "sam@example.test",
    ]);
    expect(guests.value[0].memberLinks[0].isPrimary).toBe(true);
  });
});

/**
 * The duplicate rule, which is the thing this ticket is really about. A silent
 * parallel household for somebody who is already in a family is precisely the
 * duplication the product exists to prevent, arriving through the back door.
 */
describe("an address that is already in one of the host's households", () => {
  it("invites that household instead of making a second one", async () => {
    const { user, event } = await host();
    const patels = await createFamily(user.id, { name: "The Patels" });
    await createFamilyMember(patels.id, {
      name: "Ravi",
      email: "ravi@example.test",
    });
    await createFamilyMember(patels.id, { name: "Asha", email: null });

    const result = await inviteByEmail(event.id, user.id, "ravi@example.test");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.results).toEqual([
      {
        address: "ravi@example.test",
        outcome: "MATCHED",
        familyId: patels.id,
        familyName: "The Patels",
      },
    ]);

    // No second household, and the whole household was invited — Asha too.
    expect(await householdsOf(user.id)).toHaveLength(1);
    const guests = await listInvitations(event.id, user.id);
    if (!guests.ok) return;
    expect(guests.value).toHaveLength(1);
    expect(guests.value[0].familyId).toBe(patels.id);
    expect(guests.value[0].members.withoutEmail.map((m) => m.name)).toEqual([
      "Asha",
    ]);
  });

  it("matches however the host capitalised or spaced it", async () => {
    const { user, event } = await host();
    const patels = await createFamily(user.id, { name: "The Patels" });
    await createFamilyMember(patels.id, {
      name: "Ravi",
      email: "Ravi@Example.Test",
    });

    const result = await inviteByEmail(event.id, user.id, "  rAvI@example.TEST ");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.results[0].outcome).toBe("MATCHED");
    expect(await householdsOf(user.id)).toHaveLength(1);
  });

  it("does not reach into another host's household", async () => {
    const { user, event } = await host();
    const stranger = await createUser();
    const theirs = await createFamily(stranger.id, { name: "Not Yours" });
    await createFamilyMember(theirs.id, {
      name: "Ravi",
      email: "ravi@example.test",
    });

    const result = await inviteByEmail(event.id, user.id, "ravi@example.test");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // A new household of the host's own, not a second host attached to
    // somebody else's relatives.
    expect(result.results[0].outcome).toBe("CREATED");
    expect(await householdsOf(stranger.id)).toHaveLength(1);
    const mine = await householdsOf(user.id);
    expect(mine).toHaveLength(1);
    expect(mine[0].name).toBe("ravi's household");
  });

  it("does not match an ad-hoc household from the general link", async () => {
    const { user, event } = await host();
    const adhoc = await createFamily(null, { name: "Walk-up", isAdHoc: true });
    await createFamilyMember(adhoc.id, {
      name: "Ravi",
      email: "ravi@example.test",
    });

    const result = await inviteByEmail(event.id, user.id, "ravi@example.test");

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.results[0].outcome).toBe("CREATED");
  });

  it("reports an address whose household is already on the guest list, and sends nothing", async () => {
    const { user, event } = await host();
    const patels = await createFamily(user.id, { name: "The Patels" });
    await createFamilyMember(patels.id, {
      name: "Ravi",
      email: "ravi@example.test",
    });
    await inviteByEmail(event.id, user.id, "ravi@example.test");

    const before = await listInvitations(event.id, user.id);
    if (!before.ok) return;
    const sentAt = before.value[0].lastSentAt;
    outbox.clear();

    const again = await inviteByEmail(event.id, user.id, "ravi@example.test");

    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.results).toEqual([
      {
        address: "ravi@example.test",
        outcome: "ALREADY_INVITED",
        familyId: patels.id,
        familyName: "The Patels",
      },
    ]);
    // Not invited twice, and nobody's inbox was touched: the host asked to
    // invite this address, not to send the household its invitation again.
    expect(outbox.sent).toEqual([]);
    const after = await listInvitations(event.id, user.id);
    if (!after.ok) return;
    expect(after.value).toHaveLength(1);
    expect(after.value[0].lastSentAt).toEqual(sentAt);
  });
});

describe("a submission of several addresses", () => {
  it("invites them all in one go, however the host separated them", async () => {
    const { user, event } = await host();

    const result = await inviteByEmail(
      event.id,
      user.id,
      "sam@example.test, dev@example.test\nmira@example.test; ada@example.test",
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.results.map((r) => [r.address, r.outcome])).toEqual([
      ["sam@example.test", "CREATED"],
      ["dev@example.test", "CREATED"],
      ["mira@example.test", "CREATED"],
      ["ada@example.test", "CREATED"],
    ]);
    expect(await householdsOf(user.id)).toHaveLength(4);
    const guests = await listInvitations(event.id, user.id);
    if (!guests.ok) return;
    expect(guests.value).toHaveLength(4);
  });

  it("rejects a malformed address on its own and still sends the rest", async () => {
    const { user, event } = await host();

    const result = await inviteByEmail(
      event.id,
      user.id,
      "sam@example.test\nnot-an-address\nmira@example.test",
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.results.map((r) => [r.address, r.outcome])).toEqual([
      ["sam@example.test", "CREATED"],
      ["not-an-address", "REJECTED"],
      ["mira@example.test", "CREATED"],
    ]);
    // Rejected means nothing was created for it, not that the box was refused.
    expect(await householdsOf(user.id)).toHaveLength(2);
    expect(outbox.sent.map((m) => m.to)).toContain("mira@example.test");
  });

  it("invites a repeated address once", async () => {
    const { user, event } = await host();

    const result = await inviteByEmail(
      event.id,
      user.id,
      "sam@example.test, SAM@example.test",
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.results.map((r) => r.outcome)).toEqual([
      "CREATED",
      "REPEATED",
    ]);
    expect(await householdsOf(user.id)).toHaveLength(1);
  });

  it("refuses an empty box, and a paste longer than one sitting", async () => {
    const { user, event } = await host();

    expect(await inviteByEmail(event.id, user.id, "   \n ")).toEqual({
      ok: false,
      reason: "NONE_GIVEN",
    });

    const many = Array.from(
      { length: MAX_ADDRESSES + 1 },
      (_, i) => `guest-${i}@example.test`,
    ).join("\n");
    expect(await inviteByEmail(event.id, user.id, many)).toEqual({
      ok: false,
      reason: "TOO_MANY",
    });
    expect(await householdsOf(user.id)).toHaveLength(0);
  });
});

/**
 * The refusals are decided once, before a single household is created. A
 * cancelled event that rejected the invite *after* the household existed would
 * leave the host with a household they never asked to create and no
 * invitation — and they would create it again on the next attempt.
 */
describe("what the whole submission is refused for", () => {
  it("refuses a cancelled event without creating anything", async () => {
    const user = await createUser();
    const event = await createEvent(user.id, { status: "CANCELLED" });

    expect(await inviteByEmail(event.id, user.id, "sam@example.test")).toEqual({
      ok: false,
      reason: "EVENT_CANCELLED",
    });
    expect(await householdsOf(user.id)).toHaveLength(0);
    expect(outbox.sent).toEqual([]);
  });

  it("refuses a host who has not confirmed their own address", async () => {
    const user = await createUser({ verified: false });
    const event = await createEvent(user.id);

    expect(await inviteByEmail(event.id, user.id, "sam@example.test")).toEqual({
      ok: false,
      reason: "EMAIL_UNVERIFIED",
    });
    expect(await householdsOf(user.id)).toHaveLength(0);
  });

  it("reports somebody else's event as missing, and creates nothing", async () => {
    const owner = await createUser();
    const event = await createEvent(owner.id);
    const stranger = await createUser();

    expect(
      await inviteByEmail(event.id, stranger.id, "sam@example.test"),
    ).toEqual({ ok: false, reason: "NOT_FOUND" });
    expect(await householdsOf(stranger.id)).toHaveLength(0);
  });
});

/**
 * The last acceptance criterion, and the one that justifies the whole design:
 * a household of one that arrived as an address is a household, full stop.
 */
describe("the household a quick-add leaves behind", () => {
  it("is the host's to open, rename and add to, with the invitation still working", async () => {
    const { user, event } = await host();
    const result = await inviteByEmail(event.id, user.id, "sam@example.test");
    if (!result.ok) return;
    const first = result.results[0];
    if (first.outcome !== "CREATED") throw new Error("expected a new household");

    // It is in Your households, which excludes the ad-hoc rows.
    const mine = await listFamilies(user.id);
    expect(mine.map((f) => f.name)).toEqual(["sam's household"]);
    expect(mine[0].activeMemberCount).toBe(1);

    const before = await listInvitations(event.id, user.id);
    if (!before.ok) return;
    const token = before.value[0].invitationToken;
    const samLink = before.value[0].memberLinks.find(
      (l) => l.email === "sam@example.test",
    );
    expect(token).toBeTruthy();
    expect(samLink?.responseToken).toBeTruthy();
    expect(before.value[0].source).toBe("HOST");

    const renamed = await renameFamily(first.familyId, user.id, "The Okonkwos");
    expect(renamed.ok).toBe(true);
    await addMember(first.familyId, user.id, {
      name: "Ada",
      email: "ada@example.test",
    });

    const after = await listInvitations(event.id, user.id);
    if (!after.ok) return;
    // Renaming the household and adding to it does not rotate any link, so the
    // message already in sam's inbox still opens the invitation — and still
    // answers it.
    expect(after.value[0].invitationToken).toBe(token);
    expect(
      after.value[0].memberLinks.find((l) => l.email === "sam@example.test")
        ?.responseToken,
    ).toBe(samLink?.responseToken);
    // Ada, added after the invitation went out, has no credential until the
    // host sends again: `issueMemberCredentials` runs on invite, not on
    // `addMember`.
    expect(after.value[0].memberLinks.map((l) => l.email)).toEqual([
      "sam@example.test",
    ]);
    expect(after.value[0].familyName).toBe("The Okonkwos");
    expect(after.value[0].members.withEmail.map((m) => m.email)).toEqual([
      "sam@example.test",
      "ada@example.test",
    ]);
  });
});
