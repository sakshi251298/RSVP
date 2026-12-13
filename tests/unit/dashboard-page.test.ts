import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import DashboardPage from "@/app/host/events/[id]/dashboard/page";
import { POST as SUBMIT } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { callJson } from "../helpers/call";
import { eq } from "drizzle-orm";
import { getDb } from "@/db/client";
import { familyMembers } from "@/db/schema";
import { deriveToken } from "@/lib/tokens";
import {
  createUser,
  createSession,
  createFamily,
  createFamilyMember,
  createEvent,
  createInvitation,
} from "../helpers/factories";

/**
 * The page the host actually looks at. A server component, so it renders to
 * markup and can be read without a browser.
 *
 * The assertions are about what the host can read — the two headcounts, which
 * households are which, the links — not about markup structure. A restyle must
 * not break these; a missing number must.
 *
 * There is no login flow in this project by ruling, so the page authenticates
 * with the same opaque session the API uses, carried in an HttpOnly cookie.
 * The session here is real — a `sessions` row the factory inserted, looked up
 * in the database on every render. The only thing stubbed is `next/headers`,
 * which is Next's request-scoped cookie jar and exists nowhere outside a
 * server request; the token in it is the host's genuine one, and an invalid
 * one is refused by the same lookup the API uses.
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

async function render(
  eventId: string,
  session: { token?: string } | Record<string, never>,
  search: Record<string, string> = {},
): Promise<string> {
  jar.token = "token" in session ? (session.token ?? null) : null;
  const element = await DashboardPage({
    params: Promise.resolve({ id: eventId }),
    searchParams: Promise.resolve(search),
  });
  return renderToStaticMarkup(element);
}

/**
 * Where the page sent a visitor instead of rendering, or null if it rendered.
 *
 * `redirect()` works by throwing, and Next encodes the destination into the
 * thrown error's `digest` as `NEXT_REDIRECT;<kind>;<url>;<status>;`. Reading it
 * is the only way to see a redirect from a server component rendered outside a
 * real request, and it is what Next's own tests do.
 */
async function redirectedTo(
  eventId: string,
  session: { token?: string } | Record<string, never>,
): Promise<string | null> {
  try {
    await render(eventId, session);
    return null;
  } catch (thrown) {
    const digest = (thrown as { digest?: string }).digest ?? "";
    if (!digest.startsWith("NEXT_REDIRECT")) throw thrown;
    return digest.split(";")[2] ?? "";
  }
}

async function respond(token: string, body: Record<string, unknown>) {
  const result = await callJson(SUBMIT, {
    url: `/api/v1/public/invitations/${token}/rsvp`,
    method: "POST",
    params: { token },
    json: body,
    ip: "198.51.100.9",
  });
  expect(result.status).toBeLessThan(300);
}

/**
 * The page as a person reads it: tags stripped, whitespace collapsed.
 *
 * The point of these assertions is the *sentence* the host's eye assembles —
 * "Confirmed 4 people" — which is the one thing a re-skin must never break and
 * the one thing a markup-shaped assertion cannot see. A restyle may move the
 * number anywhere it likes as long as the unit word still lands beside it.
 */
function readable(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&[a-z]+;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

async function household(
  eventId: string,
  name: string,
  memberNames: string[] = [`${name} (one)`],
) {
  const owner = await createUser();
  const family = await createFamily(owner.id, { name });
  const members = [];
  for (const memberName of memberNames) {
    members.push(await createFamilyMember(family.id, { name: memberName }));
  }
  return { members, ...(await createInvitation(eventId, family.id)) };
}

/** One submission in which everybody in the household says the same thing. */
const allSay = (
  members: { id: string }[],
  status: "YES" | "NO" | "MAYBE",
) => ({ attendance: members.map((m) => ({ memberId: m.id, status })) });

async function scenario() {
  const host = await createUser();
  const event = await createEvent(host.id, { title: "Diwali at the Patels" });

  const patels = await household(event.id, "The Patels", [
    "Asha",
    "Ravi",
    "Mira",
    "Dev",
  ]);
  const okonkwos = await household(event.id, "The Okonkwos", ["Ada", "Chidi"]);
  const lindqvists = await household(event.id, "The Lindqvists", [
    "Elsa",
    "Astrid",
    "Nils",
  ]);
  await household(event.id, "The Novaks"); // silent

  await respond(patels.responseToken, {
    ...allSay(patels.members, "YES"),
    message: "Bringing dessert.",
  });
  await respond(okonkwos.responseToken, allSay(okonkwos.members, "NO"));
  await respond(lindqvists.responseToken, allSay(lindqvists.members, "MAYBE"));

  // The same figures as before, counted from people rather than declared:
  // 4 confirmed, 3 tentative, 3 of 4 households answered.
  return { host, event, patels };
}

describe("the host dashboard page", () => {
  it("shows the two headcounts, labelled so they cannot be confused", async () => {
    const { host, event } = await scenario();
    const html = await render(event.id, { token: host.token });

    expect(html).toContain("Diwali at the Patels");

    // People.
    expect(html).toMatch(/Confirmed[\s\S]{0,120}>4</);
    expect(html).toMatch(/Tentative[\s\S]{0,120}>3</);
    expect(html.toLowerCase()).toContain("people");

    // Households — a different figure, said in a different word.
    expect(html.toLowerCase()).toContain("households");
    expect(html).toMatch(/Yes[\s\S]{0,120}>1</);
    expect(html.toLowerCase()).toContain("no answer yet");

    // Response rate, in households.
    expect(html).toContain("75%");
  });

  it("says 'people' next to every headcount and 'household' next to every household count", async () => {
    const { host, event } = await scenario();
    const text = readable(await render(event.id, { token: host.token }));

    // The caterer's figures. Four people are coming; three more might.
    expect(text).toContain("Confirmed 4 people");
    expect(text).toContain("Tentative 3 people");

    // The household figures. One household said yes — which is not four
    // chairs, and is not the same kind of number as the one above.
    expect(text).toContain("Yes 1 household");
    expect(text).toContain("No answer yet 1 household");

    // The conflation this product exists to prevent, in both directions: a
    // people figure must never be counted in households, nor the reverse.
    expect(text).not.toContain("Confirmed 4 households");
    expect(text).not.toContain("Tentative 3 households");
    expect(text).not.toContain("Yes 1 people");
  });

  it("leads with the people headcount and puts households below it", async () => {
    const { host, event } = await scenario();
    const html = await render(event.id, { token: host.token });

    // The host's real question is how many people walk through the door, so
    // that section comes first. If these ever swap, the page is answering the
    // question the host did not ask.
    const people = html.indexOf("How many people are coming");
    const households = html.indexOf("Households");
    expect(people).toBeGreaterThan(-1);
    expect(households).toBeGreaterThan(people);
  });

  it("says nobody has been invited rather than showing a wall of zeroes", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { title: "Nobody's Party" });

    const text = readable(await render(event.id, { token: host.token }));

    expect(text).toContain("No invitations yet");
    // A row of zeroes and a 0% response rate is not information; it is the
    // page pretending to have an answer.
    expect(text).not.toContain("Response rate");
    expect(text).not.toContain("Confirmed 0 people");
  });

  it("says nobody has answered yet, with the headcounts still on screen", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { title: "Early Days" });
    await household(event.id, "The Ferreiras");
    await household(event.id, "The Haddads");

    const text = readable(await render(event.id, { token: host.token }));

    expect(text).toContain("Nobody has answered yet");
    // Still the real figures, not an empty page: zero people confirmed out of
    // two households invited is the honest state of things.
    expect(text).toContain("Confirmed 0 people");
    expect(text).toContain("Invited 2 households");
    // And the households themselves are listed, so the host can chase them.
    expect(text).toContain("The Ferreiras");
  });

  it("shows each household's guests, message and when they answered", async () => {
    const { host, event } = await scenario();
    const html = await render(event.id, { token: host.token });

    expect(html).toContain("The Patels");
    // KAN-46: the household's people are listed one by one, each with their own
    // state, instead of as one comma-joined line of who is coming.
    const text = readable(html);
    for (const name of ["Asha", "Ravi", "Mira", "Dev"]) {
      expect(text).toContain(`${name} Coming`);
    }
    expect(html).toContain("Bringing dessert.");
    // A household that has not answered is listed, not omitted.
    expect(html).toContain("The Novaks");
    // Last-updated time is rendered for the households that answered.
    expect(html.toLowerCase()).toContain("last updated");
  });

  it("offers the invitation link and the guest list export", async () => {
    const { host, event, patels } = await scenario();
    const html = await render(event.id, { token: host.token });

    // One-click copy of this household's link.
    expect(html).toContain(`/invite/${patels.token}`);
    expect(html.toLowerCase()).toContain("copy");
    // And an export of the list.
    expect(html).toContain(`/api/v1/events/${event.id}/dashboard?format=csv`);
  });

  it("narrows the list when the host filters or searches", async () => {
    const { host, event } = await scenario();

    const onlyYes = await render(event.id, { token: host.token }, { status: "YES" });
    expect(onlyYes).toContain("The Patels");
    expect(onlyYes).not.toContain("The Okonkwos");
    // The headcount is the event's, not the filter's: still 4 confirmed.
    expect(onlyYes).toMatch(/Confirmed[\s\S]{0,120}>4</);

    const searched = await render(event.id, { token: host.token }, { q: "okonkwo" });
    expect(searched).toContain("The Okonkwos");
    expect(searched).not.toContain("The Patels");
  });

  it("shows nothing to another host, and nothing without a session", async () => {
    const { host, event } = await scenario();
    const stranger = await createUser();

    const toStranger = await render(event.id, { token: stranger.token });
    expect(toStranger).not.toContain("The Patels");
    expect(toStranger).not.toContain("Diwali at the Patels");

    // A signed-out visitor is now sent to the sign-in page rather than shown
    // a card saying they are signed out: there is a sign-in flow to send them
    // to, and `next` brings them back to this dashboard afterwards.
    const anonymous = await redirectedTo(event.id, {});
    expect(anonymous).toBe(
      `/signin?next=${encodeURIComponent(`/host/events/${event.id}/dashboard`)}`,
    );

    // Sanity: the real host does see it, so the assertions above are not
    // passing because the page renders nothing for everyone.
    expect(await render(event.id, { token: host.token })).toContain(
      "The Patels",
    );
  });

  it("never puts the session credential into the page", async () => {
    const { host, event } = await scenario();

    const html = await render(event.id, { token: host.token }, { q: "patel" });

    // Not in a link, not in a hidden field, not anywhere: the cookie carries
    // it, and the filter form submits to a URL that holds no credential.
    expect(html).not.toContain(host.token);
    expect(html).not.toContain("token=");
  });

  it("refuses a session that has expired", async () => {
    const { host, event } = await scenario();
    const expired = await createSession(host.id, {
      expiresAt: new Date(Date.now() - 1000),
    });

    // An expired session is no session: the same redirect, not a glimpse of
    // the guest list and not a different screen that would say the token was
    // once real.
    expect(await redirectedTo(event.id, { token: expired })).toBe(
      `/signin?next=${encodeURIComponent(`/host/events/${event.id}/dashboard`)}`,
    );
  });
});

describe("the host dashboard page, by person", () => {
  async function partlyAnswered() {
    const host = await createUser();
    const event = await createEvent(host.id, { title: "Diwali at the Patels" });
    const patels = await household(event.id, "The Patels", ["Asha", "Ravi", "Mira", "Dev"]);
    const novaks = await household(event.id, "The Novaks", ["Jana", "Petr"]);
    await respond(patels.responseToken, {
      attendance: [
        { memberId: patels.members[0].id, status: "YES" },
        { memberId: patels.members[1].id, status: "NO" },
        { memberId: patels.members[2].id, status: "MAYBE" },
      ],
    });
    return { host, event, patels, novaks };
  }

  it("shows each person's own state, with 'not yet answered' for the silent ones", async () => {
    const { host, event } = await partlyAnswered();
    const text = readable(await render(event.id, { token: host.token }));

    expect(text).toContain("Asha Coming");
    expect(text).toContain("Ravi Not coming");
    expect(text).toContain("Mira Maybe");
    expect(text).toContain("Dev Not yet answered");
    expect(text).toContain("Jana Not yet answered");
  });

  it("marks a partly answered household as such and names who has not replied", async () => {
    const { host, event } = await partlyAnswered();
    const text = readable(await render(event.id, { token: host.token }));

    expect(text).toContain("Partly answered");
    expect(text).toContain("3 of 4 people have answered");
    expect(text).toContain("Still to hear from Dev");
    // A household nobody has answered for is silent, not partly answered.
    expect(text).toContain("0 of 2 people have answered");
    expect(text).toContain("Still to hear from Jana, Petr");
  });

  it("counts the people still to hear from, in people, and the households they are in, in households", async () => {
    const { host, event } = await partlyAnswered();
    const text = readable(await render(event.id, { token: host.token }));

    // Dev, Jana and Petr: three people, in two households.
    expect(text).toContain("Not yet answered 3 people");
    expect(text).toContain("In 2 households");
    expect(text).not.toContain("Not yet answered 3 households");
  });

  it("says people with the unit on each household's own figures", async () => {
    const { host, event } = await partlyAnswered();
    const text = readable(await render(event.id, { token: host.token }));

    expect(text).toContain("Coming 1 person");
    expect(text).toContain("Maybe 1 person");
  });

  it("reads an unlisted guest as a typed number, side by side with listed households", async () => {
    const { host, event } = await partlyAnswered();
    const generalLink = deriveToken("event-general", event.id, event.generalLinkTokenVersion);
    const result = await callJson(SUBMIT, {
      url: `/api/v1/public/invitations/${generalLink}/rsvp`,
      method: "POST",
      params: { token: generalLink },
      json: { status: "YES", partySize: 3, householdName: "The Okonkwos" },
      ip: "198.51.100.77",
    });
    expect(result.status).toBeLessThan(300);

    const text = readable(await render(event.id, { token: host.token }));
    expect(text).toContain("The Okonkwos");
    expect(text).toContain("Party of 3 people");
    expect(text).toContain("typed by the guest");
    expect(text).toContain("Via the general link");
    // Never presented as if somebody were still to reply, nor as a bug.
    expect(text).not.toContain("Still to hear from The Okonkwos");
    expect(text).not.toMatch(/Okonkwos[^]*0 of 0 people/);
    // And the caterer's figure includes them: 1 + 3 confirmed.
    expect(text).toContain("Confirmed 4 people");
  });

  it("offers the partly-answered filter beside the others", async () => {
    const { host, event } = await partlyAnswered();
    const html = await render(event.id, { token: host.token }, { status: "PARTIAL" });
    expect(html).toContain('value="PARTIAL"');
    expect(html).toContain("The Patels");
    expect(html).not.toContain("The Novaks");
  });

  it("marks a retired member who answered, and does not wait on them", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { title: "Retire" });
    const h = await household(event.id, "The Patels", ["Asha", "Ravi"]);
    await respond(h.responseToken, allSay(h.members, "YES"));
    await getDb()
      .update(familyMembers)
      .set({ isActive: false })
      .where(eq(familyMembers.id, h.members[1].id));
    const text = readable(await render(event.id, { token: host.token }));
    expect(text).toContain("Ravi Coming Removed from household");
    expect(text).not.toContain("Still to hear from");
    expect(text).toContain("Not yet answered 0 people");
  });
});
