import { describe, it, expect } from "vitest";
import { POST as createEvent } from "@/app/api/v1/events/route";
import { POST as createFamily } from "@/app/api/v1/families/route";
import { POST as addMember } from "@/app/api/v1/families/[id]/members/route";
import { POST as inviteFamily } from "@/app/api/v1/events/[id]/invitations/route";
import { POST as submitRsvp } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { callJson } from "../helpers/call";
import { createUser } from "../helpers/factories";
import { outbox } from "../setup";

/**
 * Inviting a household tells everyone in it.
 *
 * The rule these tests exist to hold down, restated by KAN-44: one invitation
 * produces one message per member, and each carries that member's **own**
 * response credential. Nobody is sent a link that only reads.
 *
 * It used to be two kinds of message, because only the owner could answer. That
 * was the defect. A household is a list of relatives, not of accounts, so when
 * a host builds households for their guests `families.owner_id` is the host:
 * the credential went to the person throwing the party and the guests could
 * not answer their own invitation.
 *
 * What a message must still never carry is *somebody else's* credential, and
 * only the main member's may reach the household — so the assertions here are
 * on the message *bodies*, not merely on who was written to.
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
  members: Record<string, unknown>[] = [],
) {
  const { body: family } = await callJson(createFamily, {
    url: "/api/v1/families",
    json: { name },
    token: user.token,
  });
  for (const member of members) {
    await callJson(addMember, {
      url: `/api/v1/families/${family.id}/members`,
      params: { id: family.id },
      json: member,
      token: user.token,
    });
  }
  return family as { id: string; name: string };
}

function invite(user: { token: string }, eventId: string, familyId: string) {
  return callJson(inviteFamily, {
    url: `/api/v1/events/${eventId}/invitations`,
    params: { id: eventId },
    json: { familyId },
    token: user.token,
  });
}

describe("family fan-out — one invitation, every member hears", () => {
  it("sends one message per member holding an email address", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels", [
      { name: "Asha", email: "asha@example.test" },
      { name: "Ravi", email: "ravi@example.test" },
    ]);

    await invite(user, event.id, family.id);

    const recipients = outbox.sent.map((m) => m.to).sort();
    expect(recipients).toContain("asha@example.test");
    expect(recipients).toContain("ravi@example.test");
    expect(outbox.to("asha@example.test")).toHaveLength(1);
    expect(outbox.to("ravi@example.test")).toHaveLength(1);
  });

  it("sends every member their own response link", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels", [
      { name: "Meera", email: "meera@example.test" },
      { name: "Asha", email: "asha@example.test" },
    ]);

    const { body } = await invite(user, event.id, family.id);

    const linkFor = (email: string) =>
      body.memberLinks.find((l: { email: string }) => l.email === email)
        .responseToken;

    expect(outbox.to("meera@example.test")[0].text).toContain(
      linkFor("meera@example.test"),
    );
    expect(outbox.to("asha@example.test")[0].text).toContain(
      linkFor("asha@example.test"),
    );
  });

  it("never puts one member's credential in another member's message", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels", [
      { name: "Meera", email: "meera@example.test" },
      { name: "Asha", email: "asha@example.test" },
      { name: "Ravi", email: "ravi@example.test" },
    ]);

    const { body } = await invite(user, event.id, family.id);

    /*
      The assertion is on the body, not the recipient list: a message that went
      to the right address carrying the wrong link would let one relative
      answer in another's name — and Meera's, as the main member's, would let
      them answer for the whole household.
    */
    for (const link of body.memberLinks) {
      for (const message of outbox.sent.filter((m) => m.to !== link.email)) {
        expect(message.text).not.toContain(link.responseToken);
      }
    }
  });

  it("sends the household's owner nothing at all", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels", [
      { name: "Asha", email: "asha@example.test" },
    ]);

    const { body } = await invite(user, event.id, family.id);

    // The owner of a household a host built *is* the host. Mailing them the
    // credential was the defect; mailing them anything at all is now a bug.
    expect(outbox.to(user.email)).toHaveLength(0);
    expect(body.delivery.responseLinksSentTo).toEqual(["asha@example.test"]);
  });

  /**
   * Everything a member's message offers to open, tried against the write
   * endpoint. String comparison proves the *other* members' credentials are
   * absent; this proves nothing in the body reaches past its holder either.
   */
  it("gives a member no way to answer for anybody but themselves", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels", [
      { name: "Meera", email: "meera@example.test" },
      { name: "Asha", email: "asha@example.test" },
    ]);

    const { body } = await invite(user, event.id, family.id);
    const meera = body.memberLinks.find(
      (l: { email: string }) => l.email === "meera@example.test",
    );

    const tokens = tokensIn(outbox.to("asha@example.test")[0].text);
    expect(tokens.length).toBeGreaterThan(0);

    for (const token of tokens) {
      const { status, body: refused } = await callJson(submitRsvp, {
        url: `/api/v1/public/invitations/${token}/rsvp`,
        params: { token },
        json: {
          attendance: [{ memberId: meera.memberId, status: "YES" }],
        },
        ip: "203.0.113.41",
      });
      // 403 either way: a household's view link cannot answer at all, and
      // Asha's own credential cannot answer in Meera's name.
      expect(status).toBe(403);
      expect(
        ["VIEW_LINK_CANNOT_SUBMIT", "CANNOT_ANSWER_FOR_OTHERS"],
      ).toContain(refused.error.code);
    }

    // And what it *can* do: answer for Asha.
    const asha = body.memberLinks.find(
      (l: { email: string }) => l.email === "asha@example.test",
    );
    const { status } = await callJson(submitRsvp, {
      url: `/api/v1/public/invitations/${asha.responseToken}/rsvp`,
      params: { token: asha.responseToken },
      json: { status: "YES" },
      ip: "203.0.113.43",
    });
    expect(status).toBe(200);
  });

  it("gives a member added later a credential on the next send", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels", [
      { name: "Asha", email: "asha@example.test" },
    ]);
    await invite(user, event.id, family.id);

    await callJson(addMember, {
      url: `/api/v1/families/${family.id}/members`,
      params: { id: family.id },
      json: { name: "Ravi", email: "ravi@example.test" },
      token: user.token,
    });
    outbox.clear();

    const { body } = await invite(user, event.id, family.id);

    // Credentials are issued on invite, so a relative added after the first
    // send gets theirs when the host sends again — and Asha's does not rotate,
    // or the link already in her inbox would stop working.
    expect(body.memberLinks.map((l: { email: string }) => l.email)).toEqual([
      "asha@example.test",
      "ravi@example.test",
    ]);
    expect(outbox.to("ravi@example.test")).toHaveLength(1);
  });

  it("skips members with no email address and reports them to the host", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels", [
      { name: "Asha", email: "asha@example.test" },
      { name: "Nina" },
      { name: "Kiran", phone: "+1-555-0100" },
    ]);

    const { body } = await invite(user, event.id, family.id);

    // Reported, not dropped: the host can see the gap and go and ask for an
    // address, which is the entire difference between a skipped member and a
    // silently lost one.
    const skipped = body.delivery.skipped.map(
      (s: { name: string; reason: string }) => [s.name, s.reason],
    );
    expect(skipped).toEqual([
      ["Nina", "NO_EMAIL"],
      ["Kiran", "NO_EMAIL"],
    ]);
    expect(outbox.sent.map((m) => m.to)).toEqual(["asha@example.test"]);
    // One message, to the one member who can be reached. Nina and Kiran are
    // reported; nothing goes to the owner in their place.
    expect(outbox.sent).toHaveLength(1);
  });

  it("tells the host who was emailed and how far each link reaches", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels", [
      { name: "Meera", email: "meera@example.test" },
      { name: "Asha", email: "asha@example.test" },
      { name: "Nina" },
    ]);

    const { body } = await invite(user, event.id, family.id);

    // A list, not one address: there is no longer a single person who answers
    // for the household.
    expect(body.delivery.responseLinksSentTo).toEqual([
      "meera@example.test",
      "asha@example.test",
    ]);
    const emailed = body.delivery.emailed.map(
      (e: { email: string; link: string }) => [e.email, e.link],
    );
    expect(emailed).toEqual([
      ["meera@example.test", "RESPONSE_HOUSEHOLD"],
      ["asha@example.test", "RESPONSE_SELF"],
    ]);
    // Exactly one recipient's link reaches the whole household — Meera's, the
    // main member's. Everybody else answers for themselves.
    expect(
      body.delivery.emailed.filter(
        (e: { link: string }) => e.link === "RESPONSE_HOUSEHOLD",
      ),
    ).toHaveLength(1);
    expect(body.delivery.skipped).toHaveLength(1);
  });

  it("sends again when the host re-invites a household", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels", [
      { name: "Asha", email: "asha@example.test" },
    ]);

    const first = await invite(user, event.id, family.id);
    outbox.clear();
    const second = await invite(user, event.id, family.id);

    // A re-send is a re-send: the host clicked the button to reach someone who
    // missed it. The link does not change, or the one already in an inbox
    // would stop working.
    expect(second.status).toBe(200);
    expect(outbox.to("asha@example.test")).toHaveLength(1);
    expect(second.body.invitationToken).toBe(first.body.invitationToken);
    // Asha's own credential does not rotate either: the message she already
    // has, and the one she just got, open the same answer.
    expect(second.body.memberLinks[0].responseToken).toBe(
      first.body.memberLinks[0].responseToken,
    );
    expect(outbox.to("asha@example.test")[0].text).toContain(
      first.body.memberLinks[0].responseToken,
    );
  });

  it("sends nothing when the invitation is refused", async () => {
    const { user, event } = await host({ status: "CANCELLED" });
    const family = await familyOf(user, "The Patels", [
      { name: "Asha", email: "asha@example.test" },
    ]);

    const { status } = await invite(user, event.id, family.id);

    expect(status).toBe(409);
    expect(outbox.sent).toHaveLength(0);
  });

  it("hands an ad-hoc household its response link directly, with no fan-out", async () => {
    const { user, event } = await host();
    const token = event.generalLinkToken as string;

    const { status, body } = await callJson(submitRsvp, {
      url: `/api/v1/public/invitations/${token}/rsvp`,
      params: { token },
      json: { status: "YES", partySize: 2, householdName: "The Shahs" },
      ip: "203.0.113.42",
    });

    // A household that arrived through the general link has no registered
    // owner and no listed addresses: the submitter is its owner by
    // construction, and holds the credential because the response handed it
    // to them. There is nobody to fan out to.
    expect(status).toBe(200);
    expect(typeof body.responseToken).toBe("string");
    expect(outbox.sent).toHaveLength(0);
  });
});

/** Every link path segment in a message body — i.e. whatever it offers to open. */
function tokensIn(text: string): string[] {
  return [...text.matchAll(/\/invite\/([A-Za-z0-9_%-]+)/g)].map((m) =>
    decodeURIComponent(m[1]),
  );
}
