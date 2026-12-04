import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import EventsPage from "@/app/host/events/page";
import NewEventPage from "@/app/host/events/new/page";
import EditEventPage from "@/app/host/events/[id]/edit/page";
import {
  cancelEventAction,
  createEventAction,
  publishEventAction,
  updateEventAction,
} from "@/app/host/events/actions";
import { getEvent, listEvents } from "@/services/events";
import { createUser, createEvent } from "../helpers/factories";

/**
 * The host's event screens. Server components, so they render to markup and
 * can be read without a browser.
 *
 * The assertions are about what a host can read and what the forms do — which
 * events exist, what state each is in, where a form posts — not about markup
 * structure, so a restyle must not break them.
 *
 * The session is real: a `sessions` row the factory inserted, looked up in the
 * database on every render. Only `next/headers` is stubbed, because Next's
 * request-scoped cookie jar exists nowhere outside a server request.
 */
const jar = vi.hoisted(() => ({ token: null as string | null }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "rsvp_session" && jar.token
        ? { name, value: jar.token }
        : undefined,
  }),
}));

type Search = Record<string, string | string[] | undefined>;

async function renderList(
  token: string | null,
  search: Search = {},
): Promise<string> {
  jar.token = token;
  return renderToStaticMarkup(
    await EventsPage({ searchParams: Promise.resolve(search) }),
  );
}

/**
 * Where an action sent the host, or a throw if it did not redirect.
 *
 * `redirect()` works by throwing, and Next encodes the destination into the
 * thrown error's `digest` as `NEXT_REDIRECT;<kind>;<url>;<status>;`. Reading it
 * is the only way to observe a redirect outside a real request, and it is what
 * Next's own tests do.
 */
async function redirectOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (thrown) {
    const digest = (thrown as { digest?: string }).digest ?? "";
    if (!digest.startsWith("NEXT_REDIRECT")) throw thrown;
    return digest.split(";")[2] ?? "";
  }
  throw new Error("expected a redirect");
}

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  return data;
}

/** Runs an action as the holder of this session token. */
async function as<T>(token: string | null, run: () => Promise<T>): Promise<T> {
  jar.token = token;
  return run();
}

/** The fields the create form submits when every box is filled in. */
const filledIn = {
  title: "Diwali at ours",
  startsAt: "2027-11-08T18:00",
  endsAt: "2027-11-08T23:00",
  timezone: "America/Chicago",
  location: "14 Oak Street",
  rsvpDeadline: "2027-11-01T09:00",
  maxPartySize: "8",
  themeColor: "#A21CAF",
};

describe("the event list", () => {
  it("lists the signed-in host's events with their state and their date", async () => {
    const host = await createUser();
    await createEvent(host.id, {
      title: "Diwali at ours",
      status: "PUBLISHED",
      timezone: "America/Chicago",
      startsAt: new Date("2027-11-08T00:00:00.000Z"),
    });
    await createEvent(host.id, { title: "Holi next spring", status: "DRAFT" });

    const html = await renderList(host.token);

    expect(html).toContain("Diwali at ours");
    expect(html).toContain("Holi next spring");
    expect(html).toContain("Published");
    expect(html).toContain("Draft");
    // The date is read in the event's own zone: 00:00 UTC on the 8th is still
    // the evening of the 7th in Chicago, and the host means their own clock.
    expect(html).toContain("November 7, 2027");
  });

  it("says so, rather than showing an empty list, when there are no events", async () => {
    const host = await createUser();

    const html = await renderList(host.token);

    expect(html).toContain("No events yet");
  });

  it("does not show another host's events", async () => {
    const host = await createUser();
    const stranger = await createUser();
    await createEvent(stranger.id, { title: "Somebody else's wedding" });

    const html = await renderList(host.token);

    expect(html).not.toContain("Somebody else's wedding");
  });

  it("sends a signed-out visitor to sign in", async () => {
    await expect(renderList(null)).rejects.toMatchObject({
      digest: expect.stringContaining("/signin"),
    });
  });

  it("says when an event has no date set yet", async () => {
    const host = await createUser();
    await createEvent(host.id, { title: "Undated", startsAt: null });

    const html = await renderList(host.token);

    expect(html).toContain("No date yet");
  });
});

describe("the create-event form", () => {
  it("offers every field the host needs, and posts without JavaScript", async () => {
    const host = await createUser();
    jar.token = host.token;

    const html = renderToStaticMarkup(
      await NewEventPage({ searchParams: Promise.resolve({}) }),
    );

    for (const field of [
      'name="title"',
      'name="startsAt"',
      'name="endsAt"',
      'name="timezone"',
      'name="location"',
      'name="rsvpDeadline"',
      'name="maxPartySize"',
      'name="themeColor"',
    ]) {
      expect(html).toContain(field);
    }
    /*
     * A plain form of native controls with a real submit button, every one of
     * them carrying a `name` — which is what lets the browser alone serialise
     * and post it, with JavaScript off or still arriving.
     *
     * What cannot be asserted here is the `action` attribute: outside a real
     * Next request there is no server-action endpoint for React to point it
     * at, and React emits its own pre-hydration submit shim alongside. What
     * this does cover is that no field is a hidden input only script can fill
     * in, which is how a Radix control in the middle of one of these forms
     * would show up.
     */
    expect(html).toContain("<form");
    expect(html).toContain('type="submit"');
    expect(html).not.toContain('type="hidden" name="timezone"');
  });

  /**
   * The time zone is a `<select>` the host picks from, with nothing chosen for
   * them. Every deadline in this product is judged in the event's zone and the
   * reminder sweep schedules against it, so a zone guessed from the browser
   * would quietly date a host in Chicago creating an event in London.
   */
  it("makes the host choose a time zone rather than guessing one", async () => {
    const host = await createUser();
    jar.token = host.token;

    const html = renderToStaticMarkup(
      await NewEventPage({ searchParams: Promise.resolve({}) }),
    );

    expect(html).toContain("<select");
    expect(html).toContain('value="Europe/London"');
    expect(html).toContain('value="America/Chicago"');
    // No zone is chosen for the host: the empty placeholder option is the
    // selected one, and the field is required, so the form cannot be submitted
    // without a deliberate choice.
    expect(html).toContain("Choose a time zone");
    expect(html).not.toMatch(/value="[A-Za-z_]+\/[A-Za-z_]+" selected/);
    expect(html).toContain('<option value="" selected');
  });

  it("creates a draft and sends the host to it", async () => {
    const host = await createUser();

    const to = await redirectOf(() =>
      as(host.token, () => createEventAction(form(filledIn))),
    );

    const [event] = await listEvents(host.id);
    expect(to).toBe(`/host/events/${event.id}/edit?saved=1`);
    expect(event.title).toBe("Diwali at ours");
    expect(event.location).toBe("14 Oak Street");
    expect(event.maxPartySize).toBe(8);
    expect(event.timezone).toBe("America/Chicago");
    // A new event is nobody's business until the host publishes it.
    expect(event.status).toBe("DRAFT");
  });

  /**
   * The host types a wall clock; the zone they chose turns it into an instant.
   * 18:00 in Chicago on 8 November 2027 is 00:00 UTC on the 9th (CST, UTC-6).
   */
  it("reads the times as wall clocks in the zone the host chose", async () => {
    const host = await createUser();

    await redirectOf(() =>
      as(host.token, () => createEventAction(form(filledIn))),
    );

    const [event] = await listEvents(host.id);
    expect(event.startsAt?.toISOString()).toBe("2027-11-09T00:00:00.000Z");
    expect(event.endsAt?.toISOString()).toBe("2027-11-09T05:00:00.000Z");
    expect(event.rsvpDeadline?.toISOString()).toBe("2027-11-01T14:00:00.000Z");
  });

  it("reads the same wall clock differently in a different zone", async () => {
    const host = await createUser();

    await redirectOf(() =>
      as(host.token, () =>
        createEventAction(form({ ...filledIn, timezone: "Europe/London" })),
      ),
    );

    const [event] = await listEvents(host.id);
    // 18:00 in London in November is GMT, so UTC — six hours earlier than the
    // same wall clock in Chicago.
    expect(event.startsAt?.toISOString()).toBe("2027-11-08T18:00:00.000Z");
    expect(event.timezone).toBe("Europe/London");
  });

  it("takes a title and a zone alone, leaving the optional fields empty", async () => {
    const host = await createUser();

    await redirectOf(() =>
      as(host.token, () =>
        createEventAction(
          form({ title: "Something, sometime", timezone: "Asia/Kolkata" }),
        ),
      ),
    );

    const [event] = await listEvents(host.id);
    expect(event.startsAt).toBeNull();
    expect(event.endsAt).toBeNull();
    expect(event.rsvpDeadline).toBeNull();
    expect(event.maxPartySize).toBeNull();
    expect(event.location).toBeNull();
    expect(event.themeColor).toBeNull();
  });

  it("reports a bad field against that field, and writes nothing", async () => {
    const host = await createUser();

    const cases: Array<[Record<string, string>, string]> = [
      [{ title: "   " }, "title"],
      [{ timezone: "Mars/Olympus_Mons" }, "timezone"],
      [{ timezone: "" }, "timezone"],
      [{ maxPartySize: "nought" }, "maxPartySize"],
      [{ maxPartySize: "0" }, "maxPartySize"],
      [{ startsAt: "the eighth" }, "startsAt"],
      [{ themeColor: "rebeccapurple" }, "themeColor"],
    ];

    for (const [override, field] of cases) {
      const to = await redirectOf(() =>
        as(host.token, () =>
          createEventAction(form({ ...filledIn, ...override })),
        ),
      );
      expect(to).toBe(`/host/events/new?error=${field}`);
    }

    expect(await listEvents(host.id)).toHaveLength(0);
  });

  it("refuses a deadline after the start, and an end before it", async () => {
    const host = await createUser();

    const late = await redirectOf(() =>
      as(host.token, () =>
        createEventAction(
          form({ ...filledIn, rsvpDeadline: "2027-11-09T09:00" }),
        ),
      ),
    );
    expect(late).toBe("/host/events/new?error=rsvpDeadline");

    const backwards = await redirectOf(() =>
      as(host.token, () =>
        createEventAction(form({ ...filledIn, endsAt: "2027-11-08T09:00" })),
      ),
    );
    expect(backwards).toBe("/host/events/new?error=endsAt");

    expect(await listEvents(host.id)).toHaveLength(0);
  });

  it("shows the message against the field the host got wrong", async () => {
    const host = await createUser();
    jar.token = host.token;

    const html = renderToStaticMarkup(
      await NewEventPage({ searchParams: Promise.resolve({ error: "themeColor" }) }),
    );

    expect(html).toContain("role=\"alert\"");
    expect(html.toLowerCase()).toContain("colour");
  });

  it("sends a signed-out visitor to sign in rather than writing", async () => {
    const to = await redirectOf(() =>
      as(null, () => createEventAction(form(filledIn))),
    );

    expect(to).toContain("/signin");
  });
});

describe("the theme colour field", () => {
  it("stores what the host typed as the hex form useEventTheme accepts", async () => {
    const host = await createUser();

    await redirectOf(() =>
      as(host.token, () =>
        createEventAction(form({ ...filledIn, themeColor: "#A21CAF" })),
      ),
    );

    const [event] = await listEvents(host.id);
    // Lower-cased and six digits, which is what `parseThemeColor` returns —
    // what is stored is exactly what the invitation page will paint with.
    expect(event.themeColor).toBe("#a21caf");
  });

  it("accepts the shorthand and the hash-less forms a host might type", async () => {
    const host = await createUser();

    for (const [typed, stored] of [
      ["#0f766e", "#0f766e"],
      ["0f766e", "#0f766e"],
      ["#0F7", "#00ff77"],
      ["0f7", "#00ff77"],
    ]) {
      await redirectOf(() =>
        as(host.token, () =>
          createEventAction(
            form({ title: `Colour ${typed}`, timezone: "UTC", themeColor: typed }),
          ),
        ),
      );
      const events = await listEvents(host.id);
      expect(events[events.length - 1].themeColor).toBe(stored);
    }
  });

  it("refuses anything that is not hex, rather than storing a colour nobody can see", async () => {
    const host = await createUser();

    for (const typed of ["rebeccapurple", "oklch(0.5 0.1 300)", "#12345", "#ggghhh"]) {
      const to = await redirectOf(() =>
        as(host.token, () =>
          createEventAction(form({ ...filledIn, themeColor: typed })),
        ),
      );
      expect(to).toBe("/host/events/new?error=themeColor");
    }

    expect(await listEvents(host.id)).toHaveLength(0);
  });
});

async function renderEdit(
  token: string | null,
  id: string,
  search: Search = {},
): Promise<string> {
  jar.token = token;
  return renderToStaticMarkup(
    await EditEventPage({
      params: Promise.resolve({ id }),
      searchParams: Promise.resolve(search),
    }),
  );
}

describe("editing an event", () => {
  it("fills the form in with what the event says now", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, {
      title: "Diwali at ours",
      location: "14 Oak Street",
      maxPartySize: 8,
      themeColor: "#a21caf",
      timezone: "America/Chicago",
      startsAt: new Date("2027-11-09T00:00:00.000Z"),
    });

    const html = await renderEdit(host.token, event.id);

    expect(html).toContain('value="Diwali at ours"');
    expect(html).toContain('value="14 Oak Street"');
    expect(html).toContain('value="8"');
    expect(html).toContain('value="#a21caf"');
    expect(html).toContain('value="America/Chicago" selected');
    // The box shows the event's own clock — 00:00 UTC is 18:00 the evening
    // before in Chicago — not the time it is where the host is sitting.
    expect(html).toContain('value="2027-11-08T18:00"');
  });

  it("shows a London event in London's clock, whoever is editing it", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, {
      timezone: "Europe/London",
      startsAt: new Date("2027-07-04T18:30:00.000Z"),
    });

    const html = await renderEdit(host.token, event.id);

    // July in London is BST, an hour ahead of UTC.
    expect(html).toContain('value="2027-07-04T19:30"');
    expect(html).toContain('value="Europe/London" selected');
  });

  it("saves a change and leaves the fields the host did not touch alone", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, {
      title: "Diwali at ours",
      location: "14 Oak Street",
      maxPartySize: 8,
      themeColor: "#a21caf",
      status: "PUBLISHED",
    });

    const to = await redirectOf(() =>
      as(host.token, () =>
        updateEventAction(
          form({
            ...filledIn,
            eventId: event.id,
            title: "Diwali at ours, moved",
            location: "14 Oak Street",
            maxPartySize: "8",
            themeColor: "#a21caf",
          }),
        ),
      ),
    );

    expect(to).toBe(`/host/events/${event.id}/edit?saved=1`);
    const saved = await getEvent(event.id, host.id);
    expect(saved.ok && saved.value.title).toBe("Diwali at ours, moved");
    expect(saved.ok && saved.value.location).toBe("14 Oak Street");
    expect(saved.ok && saved.value.maxPartySize).toBe(8);
    expect(saved.ok && saved.value.themeColor).toBe("#a21caf");
    // Editing the details is not publishing, unpublishing or cancelling.
    expect(saved.ok && saved.value.status).toBe("PUBLISHED");
  });

  it("clears a box the host emptied", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, {
      location: "14 Oak Street",
      maxPartySize: 8,
      themeColor: "#a21caf",
    });

    await redirectOf(() =>
      as(host.token, () =>
        updateEventAction(
          form({
            eventId: event.id,
            title: "Still on",
            timezone: "America/Chicago",
            location: "",
            maxPartySize: "",
            themeColor: "",
            startsAt: "",
            endsAt: "",
            rsvpDeadline: "",
          }),
        ),
      ),
    );

    const saved = await getEvent(event.id, host.id);
    expect(saved.ok && saved.value.location).toBeNull();
    expect(saved.ok && saved.value.maxPartySize).toBeNull();
    expect(saved.ok && saved.value.themeColor).toBeNull();
    expect(saved.ok && saved.value.rsvpDeadline).toBeNull();
  });

  it("reports a bad field against that field and saves nothing", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { title: "Diwali at ours" });

    const to = await redirectOf(() =>
      as(host.token, () =>
        updateEventAction(
          form({ ...filledIn, eventId: event.id, themeColor: "puce" }),
        ),
      ),
    );

    expect(to).toBe(`/host/events/${event.id}/edit?error=themeColor`);
    const saved = await getEvent(event.id, host.id);
    expect(saved.ok && saved.value.title).toBe("Diwali at ours");
  });
});

describe("another host's event", () => {
  it("is not reachable on the edit screen", async () => {
    const host = await createUser();
    const stranger = await createUser();
    const theirs = await createEvent(stranger.id, { title: "Their wedding" });

    // Reported as missing, not forbidden: that somebody else is hosting
    // something is itself private.
    await expect(renderEdit(host.token, theirs.id)).rejects.toMatchObject({
      digest: expect.stringContaining("/host/events?error=missing"),
    });
  });

  it("cannot be edited, published or cancelled through an action", async () => {
    const host = await createUser();
    const stranger = await createUser();
    const theirs = await createEvent(stranger.id, {
      title: "Their wedding",
      status: "PUBLISHED",
    });

    for (const run of [
      () => updateEventAction(form({ ...filledIn, eventId: theirs.id })),
      () => publishEventAction(form({ eventId: theirs.id })),
      () => cancelEventAction(form({ eventId: theirs.id })),
    ]) {
      const to = await redirectOf(() => as(host.token, run));
      expect(to).toBe("/host/events?error=missing");
    }

    const untouched = await getEvent(theirs.id, stranger.id);
    expect(untouched.ok && untouched.value.title).toBe("Their wedding");
    expect(untouched.ok && untouched.value.status).toBe("PUBLISHED");
  });
});

describe("publishing a draft", () => {
  it("offers publishing on a draft and not cancelling", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { status: "DRAFT" });

    const html = await renderEdit(host.token, event.id);

    expect(html).toContain("Publish");
    expect(html).toContain("Draft");
    expect(html).not.toContain("Cancel event");
  });

  it("publishes it, so households can be invited and can answer", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { status: "DRAFT" });

    const to = await redirectOf(() =>
      as(host.token, () => publishEventAction(form({ eventId: event.id }))),
    );

    expect(to).toBe("/host/events?published=1");
    const saved = await getEvent(event.id, host.id);
    expect(saved.ok && saved.value.status).toBe("PUBLISHED");
  });
});

describe("cancelling a published event", () => {
  /**
   * The confirmation has to say what cancelling does, because what it does is
   * not what the word suggests: nothing is deleted, the guest list stays, and
   * everybody holding a link is told the event is off.
   */
  it("asks for confirmation, and the confirmation says what cancelling does", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { status: "PUBLISHED" });

    const first = await renderEdit(host.token, event.id);
    // The first click is a link to the confirmation, not the cancellation.
    expect(first).toContain("Cancel event");
    expect(first).toContain(`/host/events/${event.id}/edit?confirm=cancel`);

    const confirming = await renderEdit(host.token, event.id, {
      confirm: "cancel",
    });
    expect(confirming).toContain("is not deleted");
    expect(confirming).toContain("guest list");
    expect(confirming).toContain("no new answers");
    expect(confirming).toContain("undone");
    expect(confirming).toContain("Yes, cancel this event");
  });

  it("cancels it without deleting anything", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { status: "PUBLISHED" });

    const to = await redirectOf(() =>
      as(host.token, () => cancelEventAction(form({ eventId: event.id }))),
    );

    expect(to).toBe("/host/events?cancelled=1");
    const saved = await getEvent(event.id, host.id);
    expect(saved.ok && saved.value.status).toBe("CANCELLED");
    expect(saved.ok && saved.value.title).toBeTruthy();
  });

  it("can be put back on, because an event coming back is an ordinary thing", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { status: "CANCELLED" });

    const html = await renderEdit(host.token, event.id);
    expect(html).toContain("Cancelled");
    expect(html).toContain("Publish");

    await redirectOf(() =>
      as(host.token, () => publishEventAction(form({ eventId: event.id }))),
    );

    const saved = await getEvent(event.id, host.id);
    expect(saved.ok && saved.value.status).toBe("PUBLISHED");
  });
});
