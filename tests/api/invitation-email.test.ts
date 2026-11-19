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
 * The rule these tests exist to hold down: one invitation produces two kinds of
 * message, because only the owner may answer. The owner receives the response
 * credential; every other member receives the view-only invitation link. A
 * non-owner's message carrying a response token would hand every member the
 * power to overwrite the others' answer — so the assertions here are on the
 * message *bodies*, not merely on who was written to.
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

  it("sends the owner the response link and every other member the view link", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels", [
      // The owner listed their own account address among the members.
      { name: "Meera", email: user.email },
      { name: "Asha", email: "asha@example.test" },
    ]);

    const { body } = await invite(user, event.id, family.id);

    const ownerMessage = outbox.to(user.email)[0];
    expect(ownerMessage.text).toContain(body.responseToken);

    const memberMessage = outbox.to("asha@example.test")[0];
    expect(memberMessage.text).toContain(body.invitationToken);
  });

  it("never puts a response token in a non-owner's message", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels", [
      { name: "Meera", email: user.email },
      { name: "Asha", email: "asha@example.test" },
      { name: "Ravi", email: "ravi@example.test" },
    ]);

    const { body } = await invite(user, event.id, family.id);

    // The assertion is on the body, not the recipient list: a message that
    // merely went to the right address but carried the wrong link would hand a
    // member the power to overwrite the household's answer.
    for (const message of outbox.sent.filter((m) => m.to !== user.email)) {
      expect(message.text).not.toContain(body.responseToken);
    }
  });

  it("gives a member no way to answer with what their message contains", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels", [
      { name: "Meera", email: user.email },
      { name: "Asha", email: "asha@example.test" },
    ]);

    await invite(user, event.id, family.id);

    // Take every token-shaped string out of the member's message and try each
    // one against the write endpoint. String comparison proves the response
    // token is absent; this proves nothing else in the body answers either.
    const tokens = tokensIn(outbox.to("asha@example.test")[0].text);
    expect(tokens.length).toBeGreaterThan(0);

    for (const token of tokens) {
      const { status } = await callJson(submitRsvp, {
        url: `/api/v1/public/invitations/${token}/rsvp`,
        params: { token },
        json: { status: "YES", partySize: 2 },
        ip: "203.0.113.41",
      });
      // 403: the link is real and shows the invitation, but cannot answer.
      expect(status).toBe(403);
    }
  });

  it("sends the owner the response link even when they are not a listed member", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels", [
      { name: "Asha", email: "asha@example.test" },
    ]);

    const { body } = await invite(user, event.id, family.id);

    // A household is a list of relatives, not of accounts. If the owner's own
    // address were only sent to when they happened to list themselves, nobody
    // would hold the credential that answers.
    const ownerMessage = outbox.to(user.email)[0];
    expect(ownerMessage).toBeDefined();
    expect(ownerMessage.text).toContain(body.responseToken);
    expect(outbox.to("asha@example.test")[0].text).not.toContain(
      body.responseToken,
    );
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
    expect(outbox.sent.map((m) => m.to)).toEqual(
      expect.arrayContaining(["asha@example.test"]),
    );
    expect(outbox.sent).toHaveLength(2); // Asha, plus the owner.
  });

  it("tells the host who was emailed and which address answers", async () => {
    const { user, event } = await host();
    const family = await familyOf(user, "The Patels", [
      { name: "Meera", email: user.email },
      { name: "Asha", email: "asha@example.test" },
      { name: "Nina" },
    ]);

    const { body } = await invite(user, event.id, family.id);

    expect(body.delivery.responseLinkSentTo).toBe(user.email);
    const emailed = body.delivery.emailed.map(
      (e: { email: string; link: string }) => [e.email, e.link],
    );
    expect(emailed).toEqual([
      [user.email, "RESPONSE"],
      ["asha@example.test", "INVITATION"],
    ]);
    // Exactly one recipient may hold the credential that answers.
    expect(
      body.delivery.emailed.filter(
        (e: { link: string }) => e.link === "RESPONSE",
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
    expect(outbox.to("asha@example.test")[0].text).toContain(
      first.body.invitationToken,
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
