import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import DashboardPage from "@/app/host/events/[id]/dashboard/page";
import { POST as SUBMIT } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { callJson } from "../helpers/call";
import {
  createUser,
  createFamily,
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
 * with the same bearer session the API uses, handed to it as a query parameter
 * until a real sign-in exists.
 */
async function render(
  eventId: string,
  search: Record<string, string>,
): Promise<string> {
  const element = await DashboardPage({
    params: Promise.resolve({ id: eventId }),
    searchParams: Promise.resolve(search),
  });
  return renderToStaticMarkup(element);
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

async function household(eventId: string, name: string) {
  const owner = await createUser();
  const family = await createFamily(owner.id, { name });
  return createInvitation(eventId, family.id);
}

async function scenario() {
  const host = await createUser();
  const event = await createEvent(host.id, { title: "Diwali at the Patels" });

  const patels = await household(event.id, "The Patels");
  const okonkwos = await household(event.id, "The Okonkwos");
  const lindqvists = await household(event.id, "The Lindqvists");
  await household(event.id, "The Novaks"); // silent

  await respond(patels.responseToken, {
    status: "YES",
    partySize: 4,
    attendeeNames: ["Asha", "Ravi", "Mira", "Dev"],
    message: "Bringing dessert.",
  });
  await respond(okonkwos.responseToken, { status: "NO", partySize: 0 });
  await respond(lindqvists.responseToken, { status: "MAYBE", partySize: 3 });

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

  it("shows each household's guests, message and when they answered", async () => {
    const { host, event } = await scenario();
    const html = await render(event.id, { token: host.token });

    expect(html).toContain("The Patels");
    expect(html).toContain("Asha, Ravi, Mira, Dev");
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

    const onlyYes = await render(event.id, { token: host.token, status: "YES" });
    expect(onlyYes).toContain("The Patels");
    expect(onlyYes).not.toContain("The Okonkwos");
    // The headcount is the event's, not the filter's: still 4 confirmed.
    expect(onlyYes).toMatch(/Confirmed[\s\S]{0,120}>4</);

    const searched = await render(event.id, {
      token: host.token,
      q: "okonkwo",
    });
    expect(searched).toContain("The Okonkwos");
    expect(searched).not.toContain("The Patels");
  });

  it("shows nothing to another host, and nothing without a session", async () => {
    const { host, event } = await scenario();
    const stranger = await createUser();

    const toStranger = await render(event.id, { token: stranger.token });
    expect(toStranger).not.toContain("The Patels");
    expect(toStranger).not.toContain("Diwali at the Patels");

    const anonymous = await render(event.id, {});
    expect(anonymous).not.toContain("The Patels");
    expect(anonymous.toLowerCase()).toContain("sign in");

    // Sanity: the real host does see it, so the assertions above are not
    // passing because the page renders nothing for everyone.
    expect(await render(event.id, { token: host.token })).toContain(
      "The Patels",
    );
  });
});
