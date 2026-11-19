import { describe, it, expect, afterEach } from "vitest";
import { eq, sql } from "drizzle-orm";
import { POST as createEvent, GET as listEvents } from "@/app/api/v1/events/route";
import { GET as getEvent } from "@/app/api/v1/events/[id]/route";
import { POST as createFamily } from "@/app/api/v1/families/route";
import {
  GET as listInvitations,
  POST as inviteFamily,
} from "@/app/api/v1/events/[id]/invitations/route";
import { GET as openInvitation } from "@/app/api/v1/public/invitations/[token]/route";
import { getDb } from "@/db/client";
import { invitations } from "@/db/schema";
import {
  deriveToken,
  hashToken,
  tokenSecret,
  resetTokenSecret,
} from "@/lib/tokens";
import { callJson } from "../helpers/call";
import { createUser } from "../helpers/factories";

/**
 * Capability tokens are derived, not stored. These tests pin the four properties
 * that derivation is here to buy — regenerable, nothing usable at rest,
 * rotatable, revocable — because each of them is the kind of thing a later
 * refactor can quietly take away while every other test still passes.
 */

const eventPayload = {
  title: "Diwali at ours",
  startsAt: "2027-11-08T18:00:00.000Z",
  timezone: "America/Chicago",
  rsvpDeadline: "2027-11-01T05:00:00.000Z",
  maxPartySize: 8,
  status: "PUBLISHED",
};

async function hostWithInvitedFamily() {
  const user = await createUser();
  const { body: event } = await callJson(createEvent, {
    url: "/api/v1/events",
    json: eventPayload,
    token: user.token,
  });
  const { body: family } = await callJson(createFamily, {
    url: "/api/v1/families",
    json: { name: "The Patels" },
    token: user.token,
  });
  const { body: invitation } = await callJson(inviteFamily, {
    url: `/api/v1/events/${event.id}/invitations`,
    params: { id: event.id },
    json: { familyId: family.id },
    token: user.token,
  });
  return { user, event, family, invitation };
}

function guestList(user: { token: string }, eventId: string) {
  return callJson(listInvitations, {
    url: `/api/v1/events/${eventId}/invitations`,
    params: { id: eventId },
    token: user.token,
  });
}

/**
 * Whether a link still opens anything at all — the question every test in this
 * file is really asking. It is deliberately the *view* endpoint: an invitation
 * token admits its bearer to read, and submitting with it is refused outright
 * (KAN-6), so a submission would no longer tell us whether the token resolves.
 */
function openWith(token: string) {
  return callJson(openInvitation, {
    url: `/api/v1/public/invitations/${token}`,
    params: { token },
  });
}

describe("deriveToken", () => {
  afterEach(() => {
    delete process.env.TOKEN_SECRET;
    resetTokenSecret();
  });

  it("is deterministic, and distinct across kind, id and version", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const other = "22222222-2222-4222-8222-222222222222";

    expect(deriveToken("invitation", id, 1)).toBe(deriveToken("invitation", id, 1));
    expect(deriveToken("invitation", id, 1)).not.toBe(deriveToken("rsvp", id, 1));
    expect(deriveToken("invitation", id, 1)).not.toBe(
      deriveToken("event-general", id, 1),
    );
    expect(deriveToken("invitation", id, 1)).not.toBe(
      deriveToken("invitation", other, 1),
    );
    expect(deriveToken("invitation", id, 1)).not.toBe(
      deriveToken("invitation", id, 2),
    );
  });

  it("leaks neither the row id nor the secret, and is URL-safe", () => {
    process.env.TOKEN_SECRET = "a-secret-that-must-not-appear-in-the-output";
    resetTokenSecret();

    const id = "11111111-1111-4111-8111-111111111111";
    const token = deriveToken("invitation", id, 1);

    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    // 32 bytes of HMAC-SHA256, base64url — the same entropy the old random
    // tokens carried, so nothing downstream sees a weaker credential.
    expect(token).toHaveLength(43);
    expect(token).not.toContain(id);
    expect(token).not.toContain(id.slice(0, 8));
    expect(token).not.toContain("a-secret");
    expect(token).not.toContain("invitation");
  });

  it("is bound to the secret: a different secret yields a different token", () => {
    const id = "11111111-1111-4111-8111-111111111111";

    process.env.TOKEN_SECRET = "first-secret";
    resetTokenSecret();
    const first = deriveToken("invitation", id, 1);

    process.env.TOKEN_SECRET = "second-secret";
    resetTokenSecret();
    const second = deriveToken("invitation", id, 1);

    expect(second).not.toBe(first);
  });

  it("refuses to fall back to the dev default in production", () => {
    const previousNodeEnv = process.env.NODE_ENV;
    try {
      // @ts-expect-error NODE_ENV is typed as a literal union, not writable.
      process.env.NODE_ENV = "production";
      resetTokenSecret();
      expect(() => tokenSecret()).toThrow(/TOKEN_SECRET/);
    } finally {
      // @ts-expect-error see above.
      process.env.NODE_ENV = previousNodeEnv;
      resetTokenSecret();
    }
  });
});

describe("capability tokens at rest", () => {
  it("has no plaintext token column anywhere in the schema", async () => {
    const found = await getDb().execute<{
      table_name: string;
      column_name: string;
    }>(sql`
      select table_name, column_name
        from information_schema.columns
       where table_schema = current_schema()
         and (column_name = 'token'
              or column_name = 'general_link_token')
    `);

    expect(found.rows).toEqual([]);
  });

  it("stores only a hash the token cannot be recovered from", async () => {
    const { invitation } = await hostWithInvitedFamily();

    const [row] = await getDb()
      .select()
      .from(invitations)
      .where(eq(invitations.id, invitation.id));

    expect(row.tokenHash).toBe(hashToken(invitation.invitationToken));
    expect(Object.values(row)).not.toContain(invitation.invitationToken);
    expect(row.tokenVersion).toBe(1);
  });
});

describe("regenerating a link", () => {
  it("hands the host the same event link on every read", async () => {
    const user = await createUser();
    const { body: created } = await callJson(createEvent, {
      url: "/api/v1/events",
      json: eventPayload,
      token: user.token,
    });

    const { body: fetched } = await callJson(getEvent, {
      url: `/api/v1/events/${created.id}`,
      params: { id: created.id },
      token: user.token,
    });
    const { body: listed } = await callJson(listEvents, {
      url: "/api/v1/events",
      token: user.token,
    });

    expect(fetched.generalLinkToken).toBe(created.generalLinkToken);
    expect(listed.events[0].generalLinkToken).toBe(created.generalLinkToken);
  });

  it("hands the host the same household links on every read", async () => {
    const { user, event, invitation } = await hostWithInvitedFamily();

    const { body: first } = await guestList(user, event.id);
    const { body: second } = await guestList(user, event.id);

    expect(first.invitations[0].invitationToken).toBe(invitation.invitationToken);
    expect(first.invitations[0].responseToken).toBe(invitation.responseToken);
    expect(second.invitations[0].invitationToken).toBe(
      first.invitations[0].invitationToken,
    );
    expect(second.invitations[0].responseToken).toBe(
      first.invitations[0].responseToken,
    );
  });

  it("keeps a re-send on the link already in circulation", async () => {
    const { user, event, family, invitation } = await hostWithInvitedFamily();

    const { status, body: resent } = await callJson(inviteFamily, {
      url: `/api/v1/events/${event.id}/invitations`,
      params: { id: event.id },
      json: { familyId: family.id },
      token: user.token,
    });

    expect(status).toBe(200);
    expect(resent.invitationToken).toBe(invitation.invitationToken);
    expect((await openWith(invitation.invitationToken)).status).toBe(200);
  });
});

describe("rotating and revoking a link", () => {
  it("kills the old token when the version is bumped", async () => {
    const { invitation } = await hostWithInvitedFamily();
    const oldToken = invitation.invitationToken;

    expect((await openWith(oldToken)).status).toBe(200);

    // Rotation is exactly this: bump the version and rewrite the lookup hash.
    // No new row, no new secret, and the token itself is never written down.
    const rotated = deriveToken("invitation", invitation.id, 2);
    await getDb()
      .update(invitations)
      .set({ tokenVersion: 2, tokenHash: hashToken(rotated) })
      .where(eq(invitations.id, invitation.id));

    expect(rotated).not.toBe(oldToken);
    expect((await openWith(oldToken)).status).toBe(404);
    expect((await openWith(rotated)).status).toBe(200);
  });

  it("does not resolve a revoked invitation", async () => {
    const { invitation } = await hostWithInvitedFamily();

    await getDb()
      .update(invitations)
      .set({ revokedAt: new Date() })
      .where(eq(invitations.id, invitation.id));

    expect((await openWith(invitation.invitationToken)).status).toBe(404);
  });
});
