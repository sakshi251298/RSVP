import { describe, it, expect } from "vitest";
import { GET as listEvents, POST as createEvent } from "@/app/api/v1/events/route";
import { GET as getEvent } from "@/app/api/v1/events/[id]/route";
import { callJson } from "../helpers/call";
import { createUser } from "../helpers/factories";

/**
 * The event side of KAN-4. Just enough event to hang an invitation on: title,
 * start, time zone, RSVP deadline, max guests, status and host. Rich text,
 * flyer upload and theming are Phase 2 and have no tests here because they have
 * no code here.
 */

const validEvent = {
  title: "Diwali at ours",
  startsAt: "2027-11-08T18:00:00.000Z",
  timezone: "America/Chicago",
  rsvpDeadline: "2027-11-01T05:00:00.000Z",
  maxPartySize: 8,
  status: "PUBLISHED",
};

describe("POST /api/v1/events — the event record", () => {
  it("creates an event with title, start, time zone, deadline, max guests and status", async () => {
    const host = await createUser();

    const { status, body } = await callJson(createEvent, {
      url: "/api/v1/events",
      json: validEvent,
      token: host.token,
    });

    expect(status).toBe(201);
    expect(body.id).toBeTruthy();
    expect(body.title).toBe("Diwali at ours");
    expect(body.startsAt).toBe(validEvent.startsAt);
    expect(body.timezone).toBe("America/Chicago");
    expect(body.rsvpDeadline).toBe(validEvent.rsvpDeadline);
    expect(body.maxPartySize).toBe(8);
    expect(body.status).toBe("PUBLISHED");
  });

  it("records the caller as the host", async () => {
    const host = await createUser();

    const { body } = await callJson(createEvent, {
      url: "/api/v1/events",
      json: validEvent,
      token: host.token,
    });

    expect(body.hostId).toBe(host.id);
  });

  it("refuses an unauthenticated caller", async () => {
    const { status } = await callJson(createEvent, {
      url: "/api/v1/events",
      json: validEvent,
    });

    expect(status).toBe(401);
  });

  it("rejects an event with no title", async () => {
    const host = await createUser();

    const { status } = await callJson(createEvent, {
      url: "/api/v1/events",
      json: { ...validEvent, title: "   " },
      token: host.token,
    });

    expect(status).toBe(422);
  });

  it("rejects a time zone that is not a real IANA zone", async () => {
    const host = await createUser();

    const { status } = await callJson(createEvent, {
      url: "/api/v1/events",
      json: { ...validEvent, timezone: "Mars/Olympus_Mons" },
      token: host.token,
    });

    expect(status).toBe(422);
  });

  it("rejects an RSVP deadline after the event has started", async () => {
    const host = await createUser();

    const { status } = await callJson(createEvent, {
      url: "/api/v1/events",
      json: {
        ...validEvent,
        startsAt: "2027-11-08T18:00:00.000Z",
        rsvpDeadline: "2027-11-09T18:00:00.000Z",
      },
      token: host.token,
    });

    expect(status).toBe(422);
  });
});

describe("the event's general shareable link", () => {
  it("issues a general link when the event is created", async () => {
    const host = await createUser();

    const { body } = await callJson(createEvent, {
      url: "/api/v1/events",
      json: validEvent,
      token: host.token,
    });

    expect(typeof body.generalLinkToken).toBe("string");
    expect(body.generalLinkToken.length).toBeGreaterThanOrEqual(32);
  });

  it("issues an unguessable token that leaks no identifier or personal data", async () => {
    const host = await createUser();
    const tokens = new Set<string>();

    for (let i = 0; i < 5; i += 1) {
      const { body } = await callJson(createEvent, {
        url: "/api/v1/events",
        json: validEvent,
        token: host.token,
      });
      tokens.add(body.generalLinkToken);

      // Opaque: no internal id, no host id, no title, no email anywhere in it.
      expect(body.generalLinkToken).not.toContain(body.id);
      expect(body.generalLinkToken).not.toContain(host.id);
      expect(body.generalLinkToken.toLowerCase()).not.toContain("diwali");
      expect(body.generalLinkToken).toMatch(/^[A-Za-z0-9_-]+$/);
    }

    // Five events, five distinct tokens — nothing derived from a sequence.
    expect(tokens.size).toBe(5);
  });

  it("lets the host read the same link back, so it can be copied more than once", async () => {
    const host = await createUser();
    const { body: created } = await callJson(createEvent, {
      url: "/api/v1/events",
      json: validEvent,
      token: host.token,
    });

    const { body: fetched } = await callJson(getEvent, {
      url: `/api/v1/events/${created.id}`,
      params: { id: created.id },
      token: host.token,
    });

    expect(fetched.generalLinkToken).toBe(created.generalLinkToken);
  });
});

describe("GET /api/v1/events — the host's own events", () => {
  it("lists only the caller's events", async () => {
    const host = await createUser();
    const stranger = await createUser();
    await callJson(createEvent, {
      url: "/api/v1/events",
      json: validEvent,
      token: host.token,
    });

    const mine = await callJson(listEvents, {
      url: "/api/v1/events",
      token: host.token,
    });
    const theirs = await callJson(listEvents, {
      url: "/api/v1/events",
      token: stranger.token,
    });

    expect(mine.body.events).toHaveLength(1);
    expect(theirs.body.events).toEqual([]);
  });
});

describe("GET /api/v1/events/{id} — one event", () => {
  it("returns the host's own event", async () => {
    const host = await createUser();
    const { body: created } = await callJson(createEvent, {
      url: "/api/v1/events",
      json: validEvent,
      token: host.token,
    });

    const { status, body } = await callJson(getEvent, {
      url: `/api/v1/events/${created.id}`,
      params: { id: created.id },
      token: host.token,
    });

    expect(status).toBe(200);
    expect(body.title).toBe("Diwali at ours");
  });

  it("reports another host's event as not found", async () => {
    const host = await createUser();
    const stranger = await createUser();
    const { body: created } = await callJson(createEvent, {
      url: "/api/v1/events",
      json: validEvent,
      token: host.token,
    });

    const { status } = await callJson(getEvent, {
      url: `/api/v1/events/${created.id}`,
      params: { id: created.id },
      token: stranger.token,
    });

    expect(status).toBe(404);
  });
});
