import { describe, it, expect } from "vitest";
import { createEvent, getEvent, updateEvent } from "@/services/events";
import { POST as createEventRoute } from "@/app/api/v1/events/route";
import { PATCH as patchEventRoute } from "@/app/api/v1/events/[id]/route";
import { callJson } from "../helpers/call";
import { publicInvitation } from "@/services/public-invitation";
import { useEventTheme } from "@/lib/event-theme";
import {
  createUser,
  createEvent as insertEvent,
  createFamily,
  createInvitation,
} from "../helpers/factories";

/**
 * The per-event theme colour, end to end.
 *
 * `useEventTheme` and the invitation page have been waiting for this column
 * since KAN-19 and KAN-20; the accent was permanently null because nowhere
 * stored a colour. These tests are about the colour surviving the round trip
 * and reaching the page that paints with it — the parsing rules themselves are
 * already covered in `tests/unit/event-theme.test.ts`.
 */

const base = {
  title: "Diwali at ours",
  timezone: "America/Chicago",
};

/**
 * `createEvent` can refuse an unverified account, so it returns a result rather
 * than an event. Factory hosts are verified, so a refusal here would mean the
 * gate had changed underneath these tests — which is worth failing loudly for,
 * but is not what any of them is about. Unwrapping once keeps each test reading
 * as the colour assertion it is.
 */
async function createEventOk(
  hostId: string,
  input: Parameters<typeof createEvent>[1],
) {
  const result = await createEvent(hostId, input);
  if (!result.ok) throw new Error(`createEvent refused: ${result.reason}`);
  return result.value;
}

describe("the event theme colour", () => {
  it("is stored on the event and read back", async () => {
    const host = await createUser();

    const created = await createEventOk(host.id, { ...base, themeColor: "#a21caf" });
    expect(created.themeColor).toBe("#a21caf");

    const read = await getEvent(created.id, host.id);
    expect(read.ok && read.value.themeColor).toBe("#a21caf");
  });

  it("is null when the host chose no colour", async () => {
    const host = await createUser();

    const created = await createEventOk(host.id, base);

    expect(created.themeColor).toBeNull();
  });

  it("can be changed and cleared without touching the rest of the event", async () => {
    const host = await createUser();
    const event = await createEventOk(host.id, { ...base, themeColor: "#a21caf" });

    const recoloured = await updateEvent(event.id, host.id, {
      themeColor: "#0f766e",
    });
    expect(recoloured.ok && recoloured.value.themeColor).toBe("#0f766e");
    expect(recoloured.ok && recoloured.value.title).toBe("Diwali at ours");

    const cleared = await updateEvent(event.id, host.id, { themeColor: null });
    expect(cleared.ok && cleared.value.themeColor).toBeNull();
  });

  it("leaves the colour alone on an edit that does not mention it", async () => {
    const host = await createUser();
    const event = await createEventOk(host.id, { ...base, themeColor: "#a21caf" });

    const renamed = await updateEvent(event.id, host.id, { title: "Holi at ours" });

    expect(renamed.ok && renamed.value.themeColor).toBe("#a21caf");
  });

  /**
   * The point of the column: a guest holding an invitation link sees the
   * host's accent.
   *
   * It used to be read by `invitationPresentation`, a module in
   * `src/app/invite` that made its own token-hash lookup because
   * `PublicEventView` carried neither the colour nor the flyer. KAN-37 widened
   * the view and deleted the module, so this now reads the field off the one
   * view the page already had — which is the wiring KAN-20 built, with the
   * detour taken out of it.
   */
  it("reaches the invitation page, which turns it into accent tokens", async () => {
    const host = await createUser();
    const event = await insertEvent(host.id, { themeColor: "#0f766e" });
    const family = await createFamily(host.id);
    const { token } = await createInvitation(event.id, family.id);

    const view = await publicInvitation(token);

    expect(view?.event.themeColor).toBe("#0f766e");
    expect(useEventTheme(view?.event.themeColor ?? null)["--primary"]).toBe(
      "#0f766e",
    );
  });
});

/**
 * The colour over HTTP.
 *
 * `EventView` now carries `themeColor`, so every event the API returns names
 * it; an API that reported a field it would not accept would be the odd one
 * out, and an event created through the API could never have an accent.
 */
describe("the theme colour over the JSON API", () => {
  const validEvent = {
    title: "Diwali at ours",
    timezone: "America/Chicago",
  };

  it("takes a colour on create and reports it normalised", async () => {
    const host = await createUser();

    const { status, body } = await callJson(createEventRoute, {
      url: "/api/v1/events",
      json: { ...validEvent, themeColor: "#A21CAF" },
      token: host.token,
    });

    expect(status).toBe(201);
    expect(body.themeColor).toBe("#a21caf");
  });

  it("reports no colour as null rather than leaving the field out", async () => {
    const host = await createUser();

    const { body } = await callJson(createEventRoute, {
      url: "/api/v1/events",
      json: validEvent,
      token: host.token,
    });

    expect(body.themeColor).toBeNull();
  });

  it("refuses a colour that is not hex", async () => {
    const host = await createUser();

    const { status, body } = await callJson(createEventRoute, {
      url: "/api/v1/events",
      json: { ...validEvent, themeColor: "rebeccapurple" },
      token: host.token,
    });

    expect(status).toBe(422);
    // Named against the field, as every other validation failure is.
    expect(body.error.details.fieldErrors.themeColor).toBeTruthy();
  });

  it("changes and clears it on patch", async () => {
    const host = await createUser();
    const event = await insertEvent(host.id, { themeColor: "#a21caf" });

    const changed = await callJson(patchEventRoute, {
      url: `/api/v1/events/${event.id}`,
      method: "PATCH",
      params: { id: event.id },
      json: { themeColor: "#0F766E" },
      token: host.token,
    });
    expect(changed.body.themeColor).toBe("#0f766e");

    const cleared = await callJson(patchEventRoute, {
      url: `/api/v1/events/${event.id}`,
      method: "PATCH",
      params: { id: event.id },
      json: { themeColor: null },
      token: host.token,
    });
    expect(cleared.body.themeColor).toBeNull();
  });
});
