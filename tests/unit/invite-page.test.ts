import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import InvitePage from "@/app/invite/[token]/page";
import NotFound from "@/app/invite/[token]/not-found";
import { deriveToken } from "@/lib/tokens";
import { submitRsvp } from "@/services/submit-rsvp";
import {
  createUser,
  createFamily,
  createFamilyMember,
  createEvent,
  createInvitation,
} from "../helpers/factories";

/**
 * The first page in this project, and the only one a guest ever sees. It is a
 * server component, so it can be rendered to markup and read — no browser, no
 * jsdom, no component library to stub.
 *
 * These assertions are about what a guest can read and fill in, not about
 * markup structure: a restyle should not break them, a missing field should.
 */
async function render(token: string): Promise<string> {
  const element = await InvitePage({ params: Promise.resolve({ token }) });
  return renderToStaticMarkup(element);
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
  return { event, family, token, responseToken };
}

describe("the invitation page", () => {
  it("shows the event a guest needs to decide", async () => {
    const { token } = await invitedHousehold();
    const html = await render(token);

    expect(html).toContain("Diwali at the Patels");
    expect(html).toContain("Food from 6, fireworks at 8.");
    expect(html).toContain("41 Linden Street");
    // The start time is rendered in the event's zone, named so a guest reading
    // it from another one is not guessing.
    expect(html).toMatch(/November 7, 2027/);
    expect(html).toMatch(/C[SD]T/);
    expect(html.toLowerCase()).toContain("rsvp by");
  });

  it("offers yes, no and maybe", async () => {
    const html = await render((await invitedHousehold()).responseToken);
    expect(html).toContain('value="YES"');
    expect(html).toContain('value="NO"');
    expect(html).toContain('value="MAYBE"');
  });

  /**
   * The wording the whole party-size rule rests on. A household of four enters
   * 4, and the only thing standing between that and a catering shortfall is
   * this phrase being on the page in words.
   */
  it("says 'including yourself' next to the party size field", async () => {
    const html = await render((await invitedHousehold()).responseToken);
    expect(html.toLowerCase()).toContain("including yourself");
  });

  it("pre-fills the household's known members", async () => {
    const html = await render((await invitedHousehold()).responseToken);
    expect(html).toContain('value="Asha"');
    expect(html).toContain('value="Ravi"');
    expect(html).toContain("The Patels");
  });

  it("takes a message for the host", async () => {
    const html = await render((await invitedHousehold()).responseToken);
    expect(html.toLowerCase()).toContain("message");
  });

  it("is built for a phone", async () => {
    const html = await render((await invitedHousehold()).responseToken);
    // A single-column layout that starts at the phone width, and tap targets
    // that do not need pinch-zoom to hit.
    expect(html).toContain("@media");
    expect(html).toContain("min-height:44px");
  });

  it("asks a general-link guest who they are, since nobody listed them", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { title: "Block party" });
    const token = deriveToken(
      "event-general",
      event.id,
      event.generalLinkTokenVersion,
    );

    const html = await render(token);
    expect(html).toContain("Block party");
    expect(html).toContain('name="householdName"');
  });

  it("shows a closed event without a form to fill in", async () => {
    const { token } = await invitedHousehold({
      rsvpDeadline: new Date("2020-01-01T00:00:00Z"),
    });
    const html = await render(token);

    expect(html).toContain("Diwali at the Patels");
    expect(html.toLowerCase()).toContain("deadline");
    expect(html).not.toContain('value="MAYBE"');
  });

  it("shows a cancelled event as cancelled, and takes no answer", async () => {
    const { token } = await invitedHousehold({ status: "CANCELLED" });
    const html = await render(token);

    expect(html.toLowerCase()).toContain("cancelled");
    expect(html).not.toContain('value="MAYBE"');
  });

  /**
   * A dead link answers 404, not 200. The page always rendered the right words
   * and leaked nothing, but a 200 is the one status that says "this link is
   * real" — to a crawler, to a cache, and to anyone probing tokens.
   */
  it("answers 404 when the link matches nothing", async () => {
    await expect(render("not-a-real-token")).rejects.toSatisfy(
      (thrown: unknown) =>
        String((thrown as { digest?: string }).digest ?? "").includes("404"),
    );
  });

  it("says so in words a guest can act on, and names nothing", async () => {
    const { event } = await invitedHousehold();
    const html = renderToStaticMarkup(NotFound());

    expect(html.toLowerCase()).toContain("not found");
    expect(html).not.toContain(event.title);
    expect(html).not.toContain(event.id);
  });
});

describe("the two links show the same event and offer different powers", () => {
  it("gives a member holding the view link no form to submit with", async () => {
    const { token } = await invitedHousehold();
    const html = await render(token);

    expect(html).toContain("Diwali at the Patels");
    expect(html).not.toContain('value="MAYBE"');
    // And says why, rather than leaving a guest hunting for a missing form.
    expect(html.toLowerCase()).toContain("set up your household");
  });

  it("shows a member the answer their household has already given", async () => {
    const { token, responseToken } = await invitedHousehold();
    await submitRsvp({ token: responseToken, status: "YES", partySize: 2 });

    const html = await render(token);
    expect(html).toContain("YES");
  });

  it("opens the editor for the owner's response link", async () => {
    const { responseToken } = await invitedHousehold();
    const html = await render(responseToken);

    expect(html).toContain("Diwali at the Patels");
    expect(html).toContain('value="MAYBE"');
    expect(html).toContain("The Patels");
  });
});
