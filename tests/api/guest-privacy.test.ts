import { describe, it, expect, vi, afterEach } from "vitest";
import { GET as PUBLIC_INVITATION } from "@/app/api/v1/public/invitations/[token]/route";
import { POST as SUBMIT } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { GET as RESPONSE_GET } from "@/app/api/v1/public/rsvp/[token]/route";
import { generalLinkTokenFor } from "@/services/events";
import { callJson } from "../helpers/call";
import {
  createUser,
  createFamily,
  createFamilyMember,
  createEvent,
  createInvitation,
} from "../helpers/factories";

/**
 * What a guest must never learn about another guest, and what must never end
 * up in a log.
 *
 * A link gets forwarded. Whoever it reaches should be able to read the event
 * and answer for their own household — and learn nothing about anybody else's
 * address, phone, email or answer.
 */
async function party() {
  const host = await createUser();
  const guest = await createUser();
  const event = await createEvent(host.id, { title: "Diwali at the Patels" });

  const patels = await createFamily(guest.id, { name: "The Patels" });
  await createFamilyMember(patels.id, {
    name: "Asha",
    email: "asha@example.test",
  });
  await createFamilyMember(patels.id, {
    name: "Ravi",
    email: "ravi@example.test",
  });
  const patelInvite = await createInvitation(event.id, patels.id);

  const okonkwos = await createFamily(guest.id, { name: "The Okonkwos" });
  await createFamilyMember(okonkwos.id, {
    name: "Chidi",
    email: "chidi@example.test",
  });
  const okonkwoInvite = await createInvitation(event.id, okonkwos.id);

  return { host, event, patels, patelInvite, okonkwos, okonkwoInvite };
}

describe("what a guest can see", () => {
  it("never carries a household member's contact details", async () => {
    const { patelInvite } = await party();

    const view = await callJson(PUBLIC_INVITATION, {
      url: `/api/v1/public/invitations/${patelInvite.token}`,
      params: { token: patelInvite.token },
      ip: "203.0.113.80",
    });
    expect(view.status).toBe(200);

    const serialised = JSON.stringify(view.body);
    // Their own household's names are the point — their addresses are not.
    expect(serialised).toContain("Asha");
    expect(serialised).not.toContain("asha@example.test");
    expect(serialised).not.toContain("@example.test");
  });

  it("says nothing about another household", async () => {
    const { patelInvite, okonkwoInvite } = await party();

    // The Okonkwos answer; the Patels must not be able to see it.
    await callJson(SUBMIT, {
      url: `/api/v1/public/invitations/${okonkwoInvite.responseToken}/rsvp`,
      method: "POST",
      params: { token: okonkwoInvite.responseToken },
      json: {
        status: "YES",
        partySize: 1,
        attendeeNames: ["Chidi"],
        message: "Bringing jollof.",
      },
      ip: "203.0.113.81",
    });

    for (const [handler, token] of [
      [PUBLIC_INVITATION, patelInvite.token],
      [RESPONSE_GET, patelInvite.responseToken],
    ] as const) {
      const { body } = await callJson(handler, {
        url: `/api/v1/public/x/${token}`,
        params: { token },
        ip: "203.0.113.82",
      });
      const serialised = JSON.stringify(body);
      expect(serialised).not.toContain("Okonkwo");
      expect(serialised).not.toContain("Chidi");
      expect(serialised).not.toContain("jollof");
    }
  });

  it("gives a general-link guest no household at all to look at", async () => {
    const { event } = await party();
    const generalLink = generalLinkTokenFor(event)!;

    const { body } = await callJson(PUBLIC_INVITATION, {
      url: `/api/v1/public/invitations/${generalLink}`,
      params: { token: generalLink },
      ip: "203.0.113.83",
    });

    const serialised = JSON.stringify(body);
    expect(serialised).toContain("Diwali at the Patels");
    expect(serialised).not.toContain("Patels'"); // no household names
    expect(body.householdMembers).toEqual([]);
    expect(body.householdName).toBeNull();
    expect(serialised).not.toContain("Chidi");
    expect(serialised).not.toContain("@example.test");
  });

  it("is refused in words that repeat nothing the guest typed", async () => {
    const { event, patelInvite } = await party();
    const generalLink = generalLinkTokenFor(event)!;

    // Party size above the event's maximum: a refusal that has to explain
    // itself without quoting the household back at the log.
    const refused = await callJson(SUBMIT, {
      url: `/api/v1/public/invitations/${generalLink}/rsvp`,
      method: "POST",
      params: { token: generalLink },
      json: {
        status: "YES",
        partySize: 99,
        householdName: "The Lindqvists",
        attendeeNames: ["Ingrid Lindqvist", "ingrid@example.test"],
      },
      ip: "203.0.113.84",
    });
    expect(refused.status).toBe(422);

    const serialised = JSON.stringify(refused.body);
    expect(serialised).not.toContain("Lindqvist");
    expect(serialised).not.toContain("@example.test");
    // Nor does it hand back the credential it was called with.
    expect(serialised).not.toContain(generalLink);
    expect(serialised).not.toContain(patelInvite.responseToken);
  });
});

describe("what reaches the logs", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is nothing, on the paths a guest's details travel", async () => {
    const { event, patelInvite } = await party();
    const generalLink = generalLinkTokenFor(event)!;

    const spies = (["log", "info", "warn", "error", "debug"] as const).map(
      (level) => vi.spyOn(console, level).mockImplementation(() => {}),
    );

    // A good answer, a refused one, and an unknown link.
    await callJson(SUBMIT, {
      url: `/api/v1/public/invitations/${patelInvite.responseToken}/rsvp`,
      method: "POST",
      params: { token: patelInvite.responseToken },
      json: {
        status: "YES",
        partySize: 2,
        attendeeNames: ["Asha", "Ravi"],
        message: "asha@example.test will drive.",
      },
      ip: "203.0.113.85",
    });
    await callJson(SUBMIT, {
      url: `/api/v1/public/invitations/${generalLink}/rsvp`,
      method: "POST",
      params: { token: generalLink },
      json: { status: "YES", partySize: 99 },
      ip: "203.0.113.86",
    });
    await callJson(PUBLIC_INVITATION, {
      url: "/api/v1/public/invitations/not-a-token",
      params: { token: "not-a-token" },
      ip: "203.0.113.87",
    });

    for (const spy of spies) {
      expect(spy).not.toHaveBeenCalled();
    }
  });
});
