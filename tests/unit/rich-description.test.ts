import { createElement } from "react";
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import NewEventPage from "@/app/host/events/new/page";
import EditEventPage from "@/app/host/events/[id]/edit/page";
import { DescriptionField } from "@/app/host/events/description-field";
import InvitePage from "@/app/invite/[token]/page";
import {
  createEventAction,
  updateEventAction,
} from "@/app/host/events/actions";
import { listEvents, updateEvent } from "@/services/events";
import { RICH_MARKER } from "@/domain/rich-text";
import { auditMarkup, describeViolations } from "../helpers/axe";
import {
  createUser,
  createEvent,
  createFamily,
  createFamilyMember,
  createInvitation,
} from "../helpers/factories";

/**
 * KAN-24, end to end: the host writes a formatted description, the server
 * stores it sanitised, and the guest's page renders it — server-rendered, with
 * no client component between the markup and the guest.
 *
 * The unit-level allow-list lives in `rich-text.test.ts`. What is tested here
 * is that the allow-list is actually *on* both boundaries, which is the part a
 * refactor can quietly remove.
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

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  return data;
}

async function as<T>(token: string | null, run: () => Promise<T>): Promise<T> {
  jar.token = token;
  return run();
}

/** `redirect()` throws; the destination is encoded in the error's digest. */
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

const filledIn = { title: "Diwali at ours", timezone: "America/Chicago" };

/** Creates an event through the host's own form and returns the stored row. */
async function submitted(fields: Record<string, string>) {
  const host = await createUser();
  await redirectOf(() =>
    as(host.token, () => createEventAction(form({ ...filledIn, ...fields }))),
  );
  const [event] = await listEvents(host.id);
  return event;
}

/** An invitation link onto an event whose description is set directly. */
async function invitationShowing(description: string | null) {
  const host = await createUser();
  const guest = await createUser();
  const event = await createEvent(host.id, {
    title: "Diwali at the Patels",
    timezone: "America/Chicago",
    status: "PUBLISHED",
  });
  // Written past the service on purpose: this is the row a seed script or a
  // direct SQL write leaves behind, which the display boundary has to cope
  // with on its own.
  const { getDb } = await import("@/db/client");
  const { events } = await import("@/db/schema");
  const { eq } = await import("drizzle-orm");
  await getDb()
    .update(events)
    .set({ description })
    .where(eq(events.id, event.id));

  const family = await createFamily(guest.id, { name: "The Patels" });
  await createFamilyMember(family.id, { name: "Asha" });
  const { token, responseToken } = await createInvitation(event.id, family.id);
  return { event, token, responseToken };
}

async function renderInvite(token: string): Promise<string> {
  return renderToStaticMarkup(
    await InvitePage({ params: Promise.resolve({ token }) }),
  );
}

describe("sanitising on the server before storage", () => {
  it("stores a host's formatting, marked as rich", async () => {
    const event = await submitted({
      description: "<h2>Menu</h2><p>Dal and <strong>rice</strong>.</p>",
      descriptionFormat: "html",
    });

    expect(event.description).toBe(
      `${RICH_MARKER}<h2>Menu</h2><p>Dal and <strong>rice</strong>.</p>`,
    );
  });

  it("never lets a script tag reach the column", async () => {
    const event = await submitted({
      description: "<p>Bring a dish</p><script>steal(document.cookie)</script>",
      descriptionFormat: "html",
    });

    expect(event.description).not.toContain("script");
    expect(event.description).not.toContain("steal");
    expect(event.description).toContain("Bring a dish");
  });

  it("never lets an event-handler attribute reach the column", async () => {
    const event = await submitted({
      description: `<p onclick="steal()">Tap</p>`,
      descriptionFormat: "html",
    });

    expect(event.description).toBe(`${RICH_MARKER}<p>Tap</p>`);
  });

  it("never lets a javascript: URL reach the column", async () => {
    const event = await submitted({
      description: `<p><a href="javascript:steal()">Directions</a></p>`,
      descriptionFormat: "html",
    });

    expect(event.description?.toLowerCase()).not.toContain("javascript");
    expect(event.description).toContain("Directions");
  });

  /**
   * The no-JavaScript path. The host typed prose into a textarea, so their
   * angle brackets are their words — not markup to be stripped, and not markup
   * to be run.
   */
  it("stores a plain-text submission as text, with no marker", async () => {
    const event = await submitted({
      description: "Food from 6. Bring <3 and a dish.",
      descriptionFormat: "text",
    });

    expect(event.description).toBe("Food from 6. Bring <3 and a dish.");
  });

  /** A form that lost the hidden field is plain text, which is the safe half. */
  it("treats a submission with no format field as plain text", async () => {
    const event = await submitted({ description: "<b>Shouty</b>" });
    expect(event.description).toBe("<b>Shouty</b>");
  });

  it("sanitises on edit too, not only on create", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { timezone: "America/Chicago" });

    await redirectOf(() =>
      as(host.token, () =>
        updateEventAction(
          form({
            ...filledIn,
            eventId: event.id,
            description: `<p>Hi</p><script>steal()</script>`,
            descriptionFormat: "html",
          }),
        ),
      ),
    );

    const [stored] = await listEvents(host.id);
    expect(stored.description).toBe(`${RICH_MARKER}<p>Hi</p>`);
  });

  it("clears the description when the host empties the box", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { timezone: "America/Chicago" });
    await updateEvent(event.id, host.id, { description: "Something" });

    await redirectOf(() =>
      as(host.token, () =>
        updateEventAction(
          form({ ...filledIn, eventId: event.id, description: "" }),
        ),
      ),
    );

    const [stored] = await listEvents(host.id);
    expect(stored.description).toBeNull();
  });

  it("refuses a description longer than the limit, naming the field", async () => {
    const host = await createUser();

    const to = await redirectOf(() =>
      as(host.token, () =>
        createEventAction(
          form({
            ...filledIn,
            description: "a".repeat(5001),
            descriptionFormat: "text",
          }),
        ),
      ),
    );

    expect(to).toContain("error=description");
    expect(await listEvents(host.id)).toHaveLength(0);
  });

  /**
   * The limit is about what the host wrote, not about how much markup the
   * editor wrapped it in — so a description well inside the limit is not
   * refused because of its tags.
   */
  it("measures the limit against the words, not the markup", async () => {
    const words = "Dal and rice. ".repeat(100);
    const event = await submitted({
      description: `<ul>${"<li><strong>x</strong></li>".repeat(200)}</ul><p>${words}</p>`,
      descriptionFormat: "html",
    });

    expect(event.description).toContain("Dal and rice.");
  });
});

describe("the host's description field", () => {
  async function renderNew(token: string | null): Promise<string> {
    jar.token = token;
    return renderToStaticMarkup(
      await NewEventPage({ searchParams: Promise.resolve({}) }),
    );
  }

  async function renderEdit(token: string | null, id: string): Promise<string> {
    jar.token = token;
    return renderToStaticMarkup(
      await EditEventPage({
        params: Promise.resolve({ id }),
        searchParams: Promise.resolve({}),
      }),
    );
  }

  /**
   * The baseline the editor enhances. Without this textarea in the server's
   * own markup there is no description field at all until a bundle lands, and
   * every other form in this app submits before one does.
   */
  it("submits without JavaScript: a real textarea in the server markup", async () => {
    const html = await renderNew((await createUser()).token);

    expect(html).toContain('name="description"');
    expect(html).toContain("<textarea");
    expect(html).toContain('name="descriptionFormat"');
  });

  it("fills the box with a plain description the host wrote before", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, {
      description: "Food from 6, fireworks at 8.",
      timezone: "America/Chicago",
    });

    const html = await renderEdit(host.token, event.id);

    expect(html).toContain("Food from 6, fireworks at 8.");
    expect(html).toContain('value="text"');
  });

  /** The marker is ours. A host editing their own words should never see it. */
  it("fills the box with rich content as markup, with no marker showing", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, {
      description: `${RICH_MARKER}<p>A <strong>feast</strong>.</p>`,
      timezone: "America/Chicago",
    });

    const html = await renderEdit(host.token, event.id);

    expect(html).not.toContain("rsvp:rich");
    expect(html).toContain('value="html"');
    expect(html).toContain("feast");
  });
});

describe("the guest's invitation page", () => {
  it("renders a host's formatting", async () => {
    const { responseToken } = await invitationShowing(
      `${RICH_MARKER}<h2>Menu</h2><p>Dal and <strong>rice</strong>.</p><ul><li>Sweets</li></ul>`,
    );

    const html = await renderInvite(responseToken);

    expect(html).toContain("<h2>Menu</h2>");
    expect(html).toContain("<strong>rice</strong>");
    expect(html).toContain("<li>Sweets</li>");
  });

  it("renders a plain description written before this ticket as text", async () => {
    const { responseToken } = await invitationShowing(
      "Food from 6, fireworks at 8.",
    );

    const html = await renderInvite(responseToken);

    expect(html).toContain("Food from 6, fireworks at 8.");
  });

  /**
   * The row that never went through the write boundary. This is why the page
   * sanitises again rather than trusting the column.
   */
  it("neutralises a script tag that is already in the column", async () => {
    const { responseToken } = await invitationShowing(
      `${RICH_MARKER}<p>Hi</p><script>steal(document.cookie)</script>`,
    );

    const html = await renderInvite(responseToken);

    expect(html).toContain("Hi");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("steal");
  });

  it("neutralises an event-handler attribute that is already in the column", async () => {
    const { responseToken } = await invitationShowing(
      `${RICH_MARKER}<p onclick="steal()">Tap</p>`,
    );

    const html = await renderInvite(responseToken);

    expect(html).toContain("Tap");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("steal");
  });

  it("neutralises a javascript: URL that is already in the column", async () => {
    const { responseToken } = await invitationShowing(
      `${RICH_MARKER}<p><a href="javascript:steal()">Directions</a></p>`,
    );

    const html = await renderInvite(responseToken);

    expect(html).toContain("Directions");
    expect(html.toLowerCase()).not.toContain("javascript:");
    expect(html).not.toContain("steal");
  });

  /**
   * Unmarked legacy text is escaped, not parsed. A host who typed a script tag
   * into the old plain box wrote four words, and that is what a guest reads.
   */
  it("escapes markup in a plain description rather than running it", async () => {
    const { responseToken } = await invitationShowing(
      "<script>steal(document.cookie)</script>",
    );

    const html = await renderInvite(responseToken);

    expect(html).not.toContain("<script");
    expect(html).toContain("&lt;script&gt;");
  });

  /**
   * KAN-22's outline. The page owns the `<h1>`; a host's heading, whatever
   * level they wrote, must not collide with it or skip a level.
   */
  it("keeps the heading outline intact under a host's own headings", async () => {
    const { responseToken } = await invitationShowing(
      `${RICH_MARKER}<h2>Menu</h2><p>Dal.</p><h2>Parking</h2><p>Free.</p>`,
    );

    const html = await renderInvite(responseToken);
    const violations = await auditMarkup(html);

    expect(
      violations.length,
      violations.length === 0 ? "" : describeViolations(violations),
    ).toBe(0);
    expect((html.match(/<h1/g) ?? []).length).toBe(1);
  });

  /**
   * The guest's page is server-rendered markup and nothing else. A rich-text
   * editor is a client component by nature, which is fine on the host's form —
   * but a guest on a phone with one bar must be able to read the invitation
   * before any bundle arrives.
   */
  it("renders the description with no client component", async () => {
    const { responseToken } = await invitationShowing(
      `${RICH_MARKER}<p>A <strong>feast</strong>.</p>`,
    );

    const html = await renderInvite(responseToken);

    // `renderToStaticMarkup` of a server tree would throw on a client-only
    // hook, so reaching here with the formatting present is the proof.
    expect(html).toContain("<strong>feast</strong>");
  });

  it("shows nothing at all when the event has no description", async () => {
    const { responseToken } = await invitationShowing(null);
    const html = await renderInvite(responseToken);
    expect(html).toContain("Diwali at the Patels");
  });
});

/**
 * The field on its own, audited in the state the server renders it — which is
 * also the state it is in with scripting off, and for the moment before a
 * bundle lands. The toolbar and the `contenteditable` region only exist once
 * the component has mounted in a browser, so what is audited here is the
 * textarea that actually posts, together with its label and its hint.
 *
 * The field rather than the whole create form, deliberately. Auditing the page
 * meant auditing the time-zone `<select>` and its several hundred options,
 * which took axe seventeen seconds — close enough to this suite's
 * twenty-second timeout to be a flake — and it also reported the heading
 * outline of a Card component this ticket does not own. Whole-page audits
 * belong to the accessibility tickets; this one is about the field KAN-24 adds.
 *
 * `createElement` rather than JSX because this suite's files are `.ts`.
 */
describe("the description field meets WCAG 2.2 AA where it is server-rendered", () => {
  async function auditField(refused: boolean) {
    const html = renderToStaticMarkup(
      createElement(
        "main",
        null,
        createElement("h1", null, "New event"),
        createElement(
          "form",
          null,
          createElement(DescriptionField, {
            defaultBody: "",
            defaultFormat: "text",
            errorMessageId: refused ? "description-error" : undefined,
          }),
        ),
      ),
    );
    return { html, violations: await auditMarkup(html) };
  }

  it("is clean, and the label points at the box that posts", async () => {
    const { html, violations } = await auditField(false);

    expect(
      violations.length,
      violations.length === 0 ? "" : describeViolations(violations),
    ).toBe(0);
    expect(html).toContain('for="description"');
    expect(html).toContain('id="description"');
    expect(html).toContain('aria-describedby="description-hint"');
  });

  it("is clean, and points at the refusal, when the description was refused", async () => {
    const { html, violations } = await auditField(true);

    expect(
      violations.length,
      violations.length === 0 ? "" : describeViolations(violations),
    ).toBe(0);
    expect(html).toContain('aria-invalid="true"');
    // The hint and the refusal, in that order.
    expect(html).toContain(
      'aria-describedby="description-hint description-error"',
    );
  });

  /**
   * Said in words, because it is the reason the field is built this way round:
   * with no JavaScript the host is told the toolbar needs it, rather than being
   * left to wonder where the formatting went.
   */
  it("says the toolbar needs JavaScript, in the state that has none", async () => {
    const { html } = await auditField(false);
    expect(html).toContain("needs JavaScript");
  });
});
