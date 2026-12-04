import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import InvitePage from "@/app/invite/[token]/page";
import InvitationNotFound from "@/app/invite/[token]/not-found";
import DashboardPage from "@/app/host/events/[id]/dashboard/page";
import DashboardLoading from "@/app/host/events/[id]/dashboard/loading";
import DashboardError from "@/app/host/events/[id]/dashboard/error";
import { POST as SUBMIT } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { callJson } from "../helpers/call";
import { auditMarkup, describeViolations } from "../helpers/axe";
import {
  createUser,
  createFamily,
  createFamilyMember,
  createEvent,
  createInvitation,
} from "../helpers/factories";

/**
 * The automated WCAG 2.2 AA audit (KAN-22), over the two pages in scope: the
 * public invitation page and the host dashboard.
 *
 * **It fails the build.** It runs inside `pnpm test`, which CI runs, and CI
 * additionally runs it alone as its own named step so a failure says
 * "accessibility" rather than "a test broke". An advisory audit nobody reads is
 * worse than none, because it looks like coverage.
 *
 * Every state of a page is a different document, so every state is audited
 * separately. A page that is clean while empty and broken once a refusal
 * appears is a broken page: the refusal is the state a guest is in when they
 * need the page most.
 *
 * What the audit can and cannot see is documented on `helpers/axe`. The short
 * version: markup yes, colour and focus no. Those are
 * `tests/unit/theme-contrast.test.ts` and the manual checklist in
 * `docs/a11y/wcag-2.2-aa.md`.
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

async function invite(
  token: string,
  search: Record<string, string> = {},
): Promise<string> {
  const element = await InvitePage({
    params: Promise.resolve({ token }),
    searchParams: Promise.resolve(search),
  });
  return renderToStaticMarkup(element);
}

async function dashboard(
  eventId: string,
  sessionToken: string,
  search: Record<string, string> = {},
): Promise<string> {
  jar.token = sessionToken;
  const element = await DashboardPage({
    params: Promise.resolve({ id: eventId }),
    searchParams: Promise.resolve(search),
  });
  return renderToStaticMarkup(element);
}

/** The assertion itself, with the failure readable enough to act on. */
async function expectNoViolations(
  name: string,
  html: string,
  skip?: Record<string, string>,
) {
  const violations = await auditMarkup(html, { skip });
  expect(
    violations.length,
    violations.length === 0
      ? ""
      : `${name} has ${violations.length} WCAG 2.2 AA violation(s):\n${describeViolations(violations)}`,
  ).toBe(0);
}

async function invitedHousehold(
  overrides: Parameters<typeof createEvent>[1] = {},
) {
  const host = await createUser();
  const guest = await createUser();
  const event = await createEvent(host.id, {
    title: "Diwali at the Patels",
    description: "Food from 6, fireworks at 8.",
    location: "41 Linden Street",
    startsAt: new Date("2027-11-08T00:00:00Z"),
    timezone: "America/Chicago",
    rsvpDeadline: new Date("2027-11-01T05:00:00Z"),
    maxPartySize: 8,
    ...overrides,
  });
  const family = await createFamily(guest.id, { name: "The Patels" });
  await createFamilyMember(family.id, { name: "Asha" });
  await createFamilyMember(family.id, { name: "Ravi" });
  const { token, responseToken } = await createInvitation(event.id, family.id);
  return { host, event, family, token, responseToken };
}

describe("the public invitation page meets WCAG 2.2 AA (automated)", () => {
  it("is clean on the response link, with the form open", async () => {
    const { responseToken } = await invitedHousehold();
    await expectNoViolations(
      "invitation page, form open",
      await invite(responseToken),
    );
  });

  it("is clean on the view-only invitation link", async () => {
    const { token } = await invitedHousehold();
    await expectNoViolations(
      "invitation page, view-only link",
      await invite(token),
    );
  });

  it("is clean on the event's general link, which also asks who you are", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { title: "Street party" });
    const { deriveToken } = await import("@/lib/tokens");
    const general = deriveToken("event-general", event.id, 1);
    await expectNoViolations(
      "invitation page, general link",
      await invite(general),
    );
  });

  it("is clean with no party-size maximum, where the field is a number", async () => {
    const { responseToken } = await invitedHousehold({ maxPartySize: null });
    await expectNoViolations(
      "invitation page, unbounded party size",
      await invite(responseToken),
    );
  });

  it("is clean with a flyer, which is the one image on the page", async () => {
    const { responseToken } = await invitedHousehold({
      flyerUrl: "https://storage.example.com/flyers/diwali.jpg",
    });
    await expectNoViolations(
      "invitation page, with flyer",
      await invite(responseToken),
    );
  });

  it("is clean showing a refusal", async () => {
    const { responseToken } = await invitedHousehold();
    await expectNoViolations(
      "invitation page, refusal",
      await invite(responseToken, { error: "PARTY_SIZE_TOO_LARGE" }),
    );
  });

  it("is clean showing the saved confirmation", async () => {
    const { responseToken } = await invitedHousehold();
    await expectNoViolations(
      "invitation page, answer saved",
      await invite(responseToken, { sent: "1" }),
    );
  });

  it("is clean when the event is cancelled", async () => {
    const { responseToken } = await invitedHousehold({ status: "CANCELLED" });
    await expectNoViolations(
      "invitation page, cancelled",
      await invite(responseToken),
    );
  });

  it("is clean when the deadline has passed", async () => {
    const { responseToken } = await invitedHousehold({
      rsvpDeadline: new Date("2020-01-01T00:00:00Z"),
    });
    await expectNoViolations(
      "invitation page, deadline passed",
      await invite(responseToken),
    );
  });

  it("is clean when the link opens nothing", async () => {
    await expectNoViolations(
      "invitation not found",
      renderToStaticMarkup(InvitationNotFound()),
    );
  });
});

describe("the host dashboard meets WCAG 2.2 AA (automated)", () => {
  async function household(eventId: string, name: string) {
    const owner = await createUser();
    const family = await createFamily(owner.id, { name });
    return createInvitation(eventId, family.id);
  }

  async function respond(token: string, body: Record<string, unknown>) {
    const result = await callJson(SUBMIT, {
      url: `/api/v1/public/invitations/${token}/rsvp`,
      method: "POST",
      params: { token },
      json: body,
      ip: "198.51.100.44",
    });
    expect(result.status).toBeLessThan(300);
  }

  async function populated() {
    const host = await createUser();
    const event = await createEvent(host.id, { title: "Diwali at the Patels" });

    const patels = await household(event.id, "The Patels");
    const okonkwos = await household(event.id, "The Okonkwos");
    const lindqvists = await household(event.id, "The Lindqvists");
    await household(event.id, "The Novaks");

    await respond(patels.responseToken, {
      status: "YES",
      partySize: 4,
      attendeeNames: ["Asha", "Ravi", "Mira", "Dev"],
      message: "Bringing dessert.",
    });
    await respond(okonkwos.responseToken, { status: "NO", partySize: 0 });
    await respond(lindqvists.responseToken, { status: "MAYBE", partySize: 3 });

    return { host, event };
  }

  it("is clean with a full guest list", async () => {
    const { host, event } = await populated();
    await expectNoViolations(
      "dashboard, populated",
      await dashboard(event.id, host.token),
    );
  });

  it("is clean before anyone has answered", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { title: "Quiet event" });
    await household(event.id, "The Patels");
    await expectNoViolations(
      "dashboard, nobody answered",
      await dashboard(event.id, host.token),
    );
  });

  it("is clean with nobody invited", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { title: "Brand new event" });
    await expectNoViolations(
      "dashboard, nobody invited",
      await dashboard(event.id, host.token),
    );
  });

  it("is clean when a filter matches nothing", async () => {
    const { host, event } = await populated();
    await expectNoViolations(
      "dashboard, empty filter result",
      await dashboard(event.id, host.token, { q: "nobody-by-that-name" }),
    );
  });

  it("is clean on the event a host does not own", async () => {
    const { event } = await populated();
    const stranger = await createUser();
    await expectNoViolations(
      "dashboard, not found",
      await dashboard(event.id, stranger.token),
    );
  });

  it("is clean when the render failed outright", async () => {
    const error = Object.assign(new Error("connection refused"), {
      digest: "1234567890",
    });
    await expectNoViolations(
      "dashboard, error boundary",
      renderToStaticMarkup(DashboardError({ error, reset: () => {} })),
    );
  });

  it("is clean while loading", async () => {
    await expectNoViolations(
      "dashboard, loading",
      renderToStaticMarkup(DashboardLoading()),
      {
        "page-has-heading-one":
          "A skeleton has no content yet, so it has no heading to give. " +
          "It announces itself through role=status instead.",
      },
    );
  });
});

/**
 * The specific things KAN-22 changed, asserted one at a time.
 *
 * The audit above says there is *a* label, *an* alt text, *a* heading outline.
 * It cannot say whether the help text is attached to the right field or
 * whether the refusal names the field it is about, and those are the fixes
 * that would rot silently — a later restyle moving a `span` loses the
 * association without breaking any rule axe knows.
 */
describe("what the accessibility pass actually fixed", () => {
  it("attaches the help text to its field rather than leaving it adjacent", async () => {
    const html = await invite((await invitedHousehold()).responseToken);

    // "Including yourself" is the sentence the whole party-size rule rests on.
    expect(html).toMatch(/id="partySize-help"/);
    expect(html).toMatch(
      /<(select|input)[^>]*id="partySize"[^>]*aria-describedby="partySize-help"/,
    );
    expect(html).toMatch(/id="message-help"/);
  });

  it("marks the field a refusal is about, and points it at the words", async () => {
    const { responseToken } = await invitedHousehold();
    const html = await invite(responseToken, {
      error: "PARTY_SIZE_ABOVE_MAXIMUM",
    });

    // The sentence, in a container a screen reader will treat as urgent.
    expect(html).toMatch(/role="alert"[^>]*id="rsvp-refusal"|id="rsvp-refusal"[^>]*role="alert"/);
    expect(html).toContain("at most 8 people per household");

    // And the field, invalid and describing itself with that sentence.
    expect(html).toMatch(
      /id="partySize"[^>]*aria-describedby="partySize-help rsvp-refusal"/,
    );
    expect(html).toMatch(/id="partySize"[^>]*aria-invalid="true"/);
  });

  it("does not blame a field for a refusal that is not about one", async () => {
    const { responseToken } = await invitedHousehold();
    const html = await invite(responseToken, { error: "RATE_LIMITED" });

    expect(html).toContain('role="alert"');
    expect(html).not.toContain('aria-invalid="true"');
  });

  it("puts the outcome of a submission before the invitation, and takes focus", async () => {
    const { responseToken } = await invitedHousehold();
    const refused = await invite(responseToken, { error: "STATUS_REQUIRED" });

    // Before, because a guest on a phone should not have to scroll past the
    // whole event to find out what went wrong.
    expect(refused.indexOf("Let the host know")).toBeLessThan(
      refused.indexOf("Diwali at the Patels"),
    );
    // And focused, because a role=alert that was present on load rather than
    // inserted is not reliably announced.
    expect(refused).toMatch(/tabindex="-1"[^>]*autofocus|autofocus[^>]*tabindex="-1"/);

    const saved = await invite(responseToken, { sent: "1" });
    expect(saved).toMatch(/role="status"/);
    expect(saved).toMatch(/tabindex="-1"[^>]*autofocus|autofocus[^>]*tabindex="-1"/);
  });

  it("describes the flyer rather than naming a file or repeating the title", async () => {
    const { responseToken } = await invitedHousehold({
      flyerUrl: "https://storage.example.com/flyers/diwali-final-v3.jpg",
    });
    const html = await invite(responseToken);

    const alt = /<img[^>]*alt="([^"]*)"/.exec(html)?.[1] ?? "";
    expect(alt).toContain("Flyer for Diwali at the Patels");
    expect(alt).not.toContain(".jpg");
    expect(alt).not.toBe("Diwali at the Patels");
  });

  it("names the answer rows and the two real groups, and groups nothing else", async () => {
    const html = await invite((await invitedHousehold()).responseToken);

    // Two legends: the answer, and who is coming. Not one per single field —
    // a fieldset with no legend is a group with no name.
    const legends = html.match(/<legend/g) ?? [];
    const fieldsets = html.match(/<fieldset/g) ?? [];
    expect(legends).toHaveLength(2);
    expect(fieldsets).toHaveLength(2);

    // Every positional name row says which person it is.
    expect(html).toContain('aria-label="Name of person 1"');
    expect(html).toContain('aria-label="Name of person 2"');
  });

  it("gives each household's copy button a name of its own", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { title: "Diwali" });
    for (const name of ["The Patels", "The Okonkwos"]) {
      const owner = await createUser();
      const family = await createFamily(owner.id, { name });
      await createInvitation(event.id, family.id);
    }

    const html = await dashboard(event.id, host.token);

    expect(html).toContain('aria-label="Copy link for The Patels"');
    expect(html).toContain('aria-label="Copy link for The Okonkwos"');
  });

  it("declares the guest list as a list", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { title: "Diwali" });
    const owner = await createUser();
    const family = await createFamily(owner.id, { name: "The Patels" });
    await createInvitation(event.id, family.id);

    const html = await dashboard(event.id, host.token);
    expect(html).toMatch(/<ul>\s*<li>/);
  });
});

/**
 * The audit auditing itself.
 *
 * An audit that cannot fail is the thing this ticket was written to avoid: it
 * reports green forever, nobody reads it, and it looks like coverage. If the
 * jsdom document, the axe injection or the rule selection breaks, every
 * assertion above goes quietly green — so these plant the faults and check
 * that they are caught by name.
 */
describe("the audit itself catches what it claims to", () => {
  async function ids(html: string): Promise<string[]> {
    return (await auditMarkup(html)).map((v) => v.id);
  }

  it("catches an input with no label", async () => {
    expect(await ids(`<main><h1>x</h1><input type="text"></main>`)).toContain(
      "label",
    );
  });

  it("catches an image with no alt", async () => {
    expect(await ids(`<main><h1>x</h1><img src="flyer.jpg"></main>`)).toContain(
      "image-alt",
    );
  });

  it("catches a link with no accessible name", async () => {
    expect(await ids(`<main><h1>x</h1><a href="/go"></a></main>`)).toContain(
      "link-name",
    );
  });

  it("catches a broken heading outline", async () => {
    expect(
      await ids(`<main><h1>Event</h1><h3>Jumped a level</h3></main>`),
    ).toContain("heading-order");
  });

  it("catches content sitting outside any landmark", async () => {
    expect(await ids(`<h1>Event</h1><p>Loose text</p>`)).toContain("region");
  });

  it("catches an ARIA role that does not exist", async () => {
    expect(
      await ids(`<main><h1>x</h1><div role="statusbar">Saved</div></main>`),
    ).toContain("aria-roles");
  });

  /**
   * And the limit, asserted rather than written down: contrast is not in
   * scope here, so a page could be entirely illegible and this audit would
   * still pass it. `tests/unit/theme-contrast.test.ts` is where that is
   * caught. If this ever starts failing, axe has gained the ability to judge
   * contrast without a stylesheet and the arrangement should be revisited.
   */
  it("does not pretend to judge contrast", async () => {
    expect(
      await ids(
        `<main><h1>x</h1><p style="color:#fffffe;background:#ffffff">Invisible</p></main>`,
      ),
    ).toHaveLength(0);
  });
});
