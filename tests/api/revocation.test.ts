import { describe, it, expect } from "vitest";
import { DELETE as REVOKE } from "@/app/api/v1/events/[id]/invitations/[invId]/route";
import { GET as PUBLIC_INVITATION } from "@/app/api/v1/public/invitations/[token]/route";
import { POST as SUBMIT } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import {
  GET as RESPONSE_GET,
  PATCH as RESPONSE_PATCH,
} from "@/app/api/v1/public/rsvp/[token]/route";
import { GET as LIST_INVITATIONS } from "@/app/api/v1/events/[id]/invitations/route";
import { callJson } from "../helpers/call";
import {
  createUser,
  createFamily,
  createEvent,
  createInvitation,
} from "../helpers/factories";

/**
 * Revocation, proved the only way that counts: through the real endpoints a
 * guest would use. A revoked invitation is not a flag somebody might remember
 * to check — the links it issued stop opening anything.
 */
async function invited(ip = "203.0.113.40") {
  const host = await createUser();
  const guest = await createUser();
  const event = await createEvent(host.id, { title: "Diwali at the Patels" });
  const family = await createFamily(guest.id, { name: "The Patels" });
  const { invitation, token, responseToken } = await createInvitation(
    event.id,
    family.id,
  );
  return { host, event, family, invitation, token, responseToken, ip };
}

const revoke = (eventId: string, invId: string, sessionToken?: string) =>
  callJson(REVOKE, {
    url: `/api/v1/events/${eventId}/invitations/${invId}`,
    method: "DELETE",
    params: { id: eventId, invId },
    token: sessionToken,
  });

describe("revoking an invitation", () => {
  it("stops the household's view link from opening anything", async () => {
    const ctx = await invited();

    const before = await callJson(PUBLIC_INVITATION, {
      url: `/api/v1/public/invitations/${ctx.token}`,
      params: { token: ctx.token },
      ip: "203.0.113.41",
    });
    expect(before.status).toBe(200);

    const revoked = await revoke(ctx.event.id, ctx.invitation.id, ctx.host.token);
    expect(revoked.status).toBe(200);
    expect(revoked.body.revokedAt).not.toBeNull();

    const after = await callJson(PUBLIC_INVITATION, {
      url: `/api/v1/public/invitations/${ctx.token}`,
      params: { token: ctx.token },
      ip: "203.0.113.41",
    });
    expect(after.status).toBe(404);
    // A dead link looks exactly like a wrong one.
    expect(JSON.stringify(after.body)).not.toContain("Diwali");
  });

  it("stops the household's response link from reading or answering", async () => {
    const ctx = await invited();

    await revoke(ctx.event.id, ctx.invitation.id, ctx.host.token);

    const read = await callJson(RESPONSE_GET, {
      url: `/api/v1/public/rsvp/${ctx.responseToken}`,
      params: { token: ctx.responseToken },
      ip: "203.0.113.42",
    });
    expect(read.status).toBe(404);

    const submitted = await callJson(SUBMIT, {
      url: `/api/v1/public/invitations/${ctx.responseToken}/rsvp`,
      method: "POST",
      params: { token: ctx.responseToken },
      json: { status: "YES", partySize: 2 },
      ip: "203.0.113.43",
    });
    expect(submitted.status).toBe(404);

    const edited = await callJson(RESPONSE_PATCH, {
      url: `/api/v1/public/rsvp/${ctx.responseToken}`,
      method: "PATCH",
      params: { token: ctx.responseToken },
      json: { status: "NO", partySize: 0 },
      ip: "203.0.113.44",
    });
    expect(edited.status).toBe(404);
  });

  it("is idempotent, and leaves the household on the guest list", async () => {
    const ctx = await invited();

    const first = await revoke(ctx.event.id, ctx.invitation.id, ctx.host.token);
    const second = await revoke(ctx.event.id, ctx.invitation.id, ctx.host.token);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body.revokedAt).toBe(first.body.revokedAt);

    // The host can still see that this household was invited and withdrawn.
    const list = await callJson(LIST_INVITATIONS, {
      url: `/api/v1/events/${ctx.event.id}/invitations`,
      params: { id: ctx.event.id },
      token: ctx.host.token,
    });
    expect(list.status).toBe(200);
    expect(list.body.invitations).toHaveLength(1);
    expect(list.body.invitations[0].revokedAt).not.toBeNull();
  });

  it("belongs to the host of the event and nobody else", async () => {
    const ctx = await invited();
    const stranger = await createUser();

    const anonymous = await revoke(ctx.event.id, ctx.invitation.id);
    expect(anonymous.status).toBe(401);

    const other = await revoke(ctx.event.id, ctx.invitation.id, stranger.token);
    expect(other.status).toBe(404);

    // Still working, because neither of those revoked anything.
    const view = await callJson(PUBLIC_INVITATION, {
      url: `/api/v1/public/invitations/${ctx.token}`,
      params: { token: ctx.token },
      ip: "203.0.113.45",
    });
    expect(view.status).toBe(200);
  });

  it("will not revoke an invitation belonging to another event", async () => {
    const mine = await invited();
    const theirs = await invited();

    const crossed = await revoke(
      mine.event.id,
      theirs.invitation.id,
      mine.host.token,
    );
    expect(crossed.status).toBe(404);

    const view = await callJson(PUBLIC_INVITATION, {
      url: `/api/v1/public/invitations/${theirs.token}`,
      params: { token: theirs.token },
      ip: "203.0.113.46",
    });
    expect(view.status).toBe(200);
  });
});
