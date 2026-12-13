import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import InvitePage from "@/app/invite/[token]/page";
import NotFound from "@/app/invite/[token]/not-found";
import { deriveToken } from "@/lib/tokens";
import { submitRsvp } from "@/services/submit-rsvp";
import { getDb } from "@/db/client";
import { familyMembers } from "@/db/schema";
import { asc, eq } from "drizzle-orm";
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

/** The household's member rows, in the order the page asks about them. */
async function listMemberRows(familyId: string) {
  return getDb()
    .select({
      id: familyMembers.id,
      name: familyMembers.name,
      isPrimary: familyMembers.isPrimary,
    })
    .from(familyMembers)
    .where(eq(familyMembers.familyId, familyId))
    .orderBy(asc(familyMembers.createdAt), asc(familyMembers.id));
}

/** Which members the rendered form actually asked about. */
async function listMembers(familyId: string, html: string) {
  const rows = await listMemberRows(familyId);
  return rows.filter((m) => html.includes(`attendance:${m.id}`));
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
  const { token, responseToken, linkFor } = await createInvitation(
    event.id,
    family.id,
  );
  return { event, family, token, responseToken, linkFor };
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
   * The wording the whole party-size rule rests on. A guest who typed 4 and a
   * host who catered for 3 is the failure this phrase prevents — but only a
   * guest who *types a number* can make it, and since KAN-44 that is only the
   * general link. A listed household is asked about named people instead, so
   * the sentence appears exactly where the number is asked for and nowhere
   * else: on a per-member form it would be asking about a field that is not
   * there.
   */
  it("says 'including yourself' where a guest types a number, and only there", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { title: "Block party" });
    const general = deriveToken(
      "event-general",
      event.id,
      event.generalLinkTokenVersion,
    );
    expect((await render(general)).toLowerCase()).toContain("including yourself");

    const listed = await render((await invitedHousehold()).responseToken);
    expect(listed.toLowerCase()).not.toContain("including yourself");
  });

  it("asks the main member about each person in the household by name", async () => {
    const { family, responseToken } = await invitedHousehold();
    const html = await render(responseToken);

    // Names as legends over their own choices now, not as values in a row of
    // free-text boxes: the household is known, so the page asks about people
    // rather than asking the guest to retype them.
    expect(html).toContain("Asha");
    expect(html).toContain("Ravi");
    expect(html).toContain("The Patels");
    expect(html).not.toContain('value="Asha"');

    // One radio group per person, each named for that person, so the answers
    // arrive as "who said what" and not as a single household verdict.
    const members = await listMembers(family.id, html);
    expect(members).toHaveLength(2);
  });

  it("asks an ordinary member about themselves and nobody else", async () => {
    const { family, linkFor } = await invitedHousehold();
    const asha = (await listMemberRows(family.id)).find((m) => !m.isPrimary);
    if (!asha) throw new Error("expected a non-primary member");

    const html = await render(linkFor(asha.id)!);

    expect(html).toContain(`attendance:${asha.id}`);
    expect(html).toContain(`${asha.name} (you)`);
    // Their credential cannot write anybody else's row, so the page does not
    // render a control the server would refuse.
    for (const other of (await listMemberRows(family.id)).filter(
      (m) => m.id !== asha.id,
    )) {
      expect(html).not.toContain(`attendance:${other.id}`);
    }
  });

  /**
   * KAN-45. A member who can answer only for themselves still sees the people
   * they live with and what each has said — and is told, in a sentence, why
   * the other rows are not theirs to change, rather than meeting dead controls.
   */
  it("shows an ordinary member the whole household, with only their own row editable, and says why", async () => {
    const { family, linkFor, responseToken } = await invitedHousehold();
    const rows = await listMemberRows(family.id);
    const main = rows.find((m) => m.isPrimary)!;
    const other = rows.find((m) => !m.isPrimary)!;

    await submitRsvp({
      token: responseToken,
      attendance: [{ memberId: main.id, status: "YES" }],
    });

    const html = await render(linkFor(other.id)!);

    expect(html).toContain(`attendance:${other.id}`);
    expect(html).not.toContain(`attendance:${main.id}`);
    // The main member is shown, with the answer they gave.
    expect(html).toContain(main.name);
    expect(html).toMatch(new RegExp(`${main.name}[\\s\\S]{0,400}Coming`));
    // And the page says who can change what, in words.
    expect(html).toContain(`Only ${main.name} can answer for everyone`);
    expect(html.toLowerCase()).toContain("your own answer");
  });

  it("shows a partly answered household as such, to the people in it", async () => {
    const { family, linkFor, responseToken } = await invitedHousehold();
    const rows = await listMemberRows(family.id);
    const main = rows.find((m) => m.isPrimary)!;
    const other = rows.find((m) => !m.isPrimary)!;

    await submitRsvp({
      token: responseToken,
      attendance: [{ memberId: main.id, status: "YES" }],
    });

    for (const token of [responseToken, linkFor(other.id)!]) {
      const html = await render(token);
      expect(html).toContain("1 of 2 have answered");
    }
    // Nobody having answered is not "0 of 2 have answered" noise.
    const fresh = await invitedHousehold();
    expect(await render(fresh.responseToken)).not.toContain("have answered");
  });

  /**
   * "Accept for all four" is one tap, not four — and it is a submit button, so
   * it works with scripting off.
   */
  it("gives the main member one control that answers for everyone", async () => {
    const { responseToken, linkFor, family } = await invitedHousehold();
    const html = await render(responseToken);
    const buttons = html.match(/<button[^>]*>/g) ?? [];
    expect(
      buttons.some((b) => b.includes('name="everyone"') && b.includes('value="YES"')),
    ).toBe(true);
    // Enter on a radio submits with the first submit button. That must not be
    // the one that says yes for the whole household.
    expect(buttons[0]).not.toContain('name="everyone"');

    const other = (await listMemberRows(family.id)).find((m) => !m.isPrimary)!;
    expect(await render(linkFor(other.id)!)).not.toContain('name="everyone"');
  });

  it("does not make a listed household's form look like the general link's", async () => {
    const { responseToken } = await invitedHousehold();
    const listed = await render(responseToken);
    expect(listed).not.toContain('name="partySize"');
    expect(listed).not.toContain('name="status"');
    expect(listed).not.toContain('name="householdName"');

    const host = await createUser();
    const event = await createEvent(host.id, { title: "Block party" });
    const general = await render(
      deriveToken("event-general", event.id, event.generalLinkTokenVersion),
    );
    expect(general).toContain('name="partySize"');
    expect(general).not.toContain("attendance:");
    expect(general).not.toContain('name="everyone"');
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
    /*
      And says why, rather than leaving a guest hunting for a missing form.
      The reason changed with the model: it used to be "whoever set up your
      household holds the one link that answers", which was the defect — that
      person is the host. It is now that everybody was sent one of their own.
    */
    expect(html.toLowerCase()).toContain("link of their own that can answer");
  });

  it("shows a member who in their household has said what", async () => {
    const { family, token, responseToken } = await invitedHousehold();
    const rows = await listMemberRows(family.id);
    const main = rows.find((m) => m.isPrimary)!;
    const other = rows.find((m) => !m.isPrimary)!;

    await submitRsvp({
      token: responseToken,
      attendance: [
        { memberId: main.id, status: "YES" },
        { memberId: other.id, status: "MAYBE" },
      ],
    });

    const html = await render(token);
    // Per person, because that is what an answer is now: one word for the
    // household would have hidden the MAYBE.
    expect(html).toContain("Answers so far");
    expect(html).toContain("YES");
    expect(html).toContain("MAYBE");
    expect(html).toContain(main.name);
    expect(html).toContain(other.name);
  });

  it("names who has not answered yet, so a gap is visible rather than absent", async () => {
    const { family, token, responseToken } = await invitedHousehold();
    const main = (await listMemberRows(family.id)).find((m) => m.isPrimary)!;

    await submitRsvp({ token: responseToken, status: "YES" });

    const html = await render(token);
    expect(html).toContain(main.name);
    expect(html).toContain("Not yet answered");
  });

  it("opens the editor for a member's own response link", async () => {
    const { responseToken } = await invitedHousehold();
    const html = await render(responseToken);

    expect(html).toContain("Diwali at the Patels");
    expect(html).toContain('value="MAYBE"');
    expect(html).toContain("The Patels");
  });
});
