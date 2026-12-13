import { describe, it, expect } from "vitest";
import { and, eq } from "drizzle-orm";
import { renderToStaticMarkup } from "react-dom/server";
import { POST } from "@/app/invite/[token]/respond/route";
import InvitePage from "@/app/invite/[token]/page";
import { getDb } from "@/db/client";
import { rsvpAttendance, rsvps } from "@/db/schema";
import { deriveToken } from "@/lib/tokens";
import { buildRequest } from "../helpers/call";
import {
  createUser,
  createFamily,
  createFamilyMember,
  createEvent,
  createInvitation,
} from "../helpers/factories";

/**
 * The invitation form without JavaScript.
 *
 * Guests open these links from email clients and locked-down browsers, so the
 * form is a plain `<form method="post">` against a route handler — the same
 * arrangement the sign-in page uses, and for the same reason. The client
 * component on top of it only makes the fields react; it never owns the
 * submission.
 *
 * These tests are that guarantee. They post `application/x-www-form-urlencoded`
 * with no client code in the loop at all, and they check the markup actually
 * names a POST target, because a form React would have to submit for us is a
 * form that does not submit here.
 */

let ip = 0;
const nextIp = () => `203.0.113.${(ip += 1) % 250}`;

async function invited(overrides: Parameters<typeof createEvent>[1] = {}) {
  const host = await createUser();
  const guest = await createUser();
  const event = await createEvent(host.id, {
    title: "Diwali at the Patels",
    maxPartySize: 8,
    ...overrides,
  });
  const family = await createFamily(guest.id, { name: "The Patels" });
  const asha = await createFamilyMember(family.id, { name: "Asha" });
  const ravi = await createFamilyMember(family.id, { name: "Ravi" });
  const { token, responseToken, memberLinks } = await createInvitation(
    event.id,
    family.id,
  );
  return { event, family, asha, ravi, token, responseToken, memberLinks };
}

/**
 * The event's general link, which is where a guest still types a number: the
 * party-size fields are on that form alone, because a listed household's
 * people are named and are asked about one at a time.
 */
async function generalLink(overrides: Parameters<typeof createEvent>[1] = {}) {
  const host = await createUser();
  const event = await createEvent(host.id, {
    title: "Block party",
    maxPartySize: 8,
    ...overrides,
  });
  return {
    event,
    token: deriveToken(
      "event-general",
      event.id,
      event.generalLinkTokenVersion,
    ),
  };
}

/** A browser form post: urlencoded, no JSON, no JavaScript. */
async function postForm(
  token: string,
  fields: [string, string][],
): Promise<Response> {
  const body = new URLSearchParams(fields).toString();
  return POST(
    buildRequest({
      url: `/invite/${token}/respond`,
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      ip: nextIp(),
    }),
    { params: Promise.resolve({ token }) },
  );
}

async function render(
  token: string,
  search: Record<string, string> = {},
): Promise<string> {
  const element = await InvitePage({
    params: Promise.resolve({ token }),
    searchParams: Promise.resolve(search),
  });
  return renderToStaticMarkup(element);
}

describe("the form a guest can submit with scripting disabled", () => {
  it("posts to a route handler rather than relying on client code", async () => {
    const { responseToken } = await invited();
    const html = await render(responseToken);

    expect(html).toContain('method="post"');
    expect(html).toContain(`/invite/${responseToken}/respond`);
    // Nothing in the markup may depend on a fetch to get the answer in.
    expect(html).toContain('type="submit"');
  });

  it("saves a household's answer, person by person, from a urlencoded post", async () => {
    const { event, family, asha, ravi, responseToken } = await invited();

    const response = await postForm(responseToken, [
      [`attendance:${asha.id}`, "YES"],
      [`attendance:${ravi.id}`, "MAYBE"],
      ["message", "Bringing dessert"],
    ]);

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      `/invite/${responseToken}?sent=1`,
    );

    const [saved] = await getDb()
      .select()
      .from(rsvps)
      .where(and(eq(rsvps.eventId, event.id), eq(rsvps.familyId, family.id)));
    expect(saved.status).toBe("YES");
    expect(saved.answerShape).toBe("PER_MEMBER");
    expect(saved.message).toBe("Bringing dessert");

    const rows = await getDb()
      .select({
        memberId: rsvpAttendance.familyMemberId,
        status: rsvpAttendance.status,
      })
      .from(rsvpAttendance)
      .where(eq(rsvpAttendance.rsvpId, saved.id));
    expect(Object.fromEntries(rows.map((r) => [r.memberId, r.status]))).toEqual({
      [asha.id]: "YES",
      [ravi.id]: "MAYBE",
    });
  });

  /**
   * The reason the listed-household form can be a column of plain radio groups
   * with no client code: a member nobody touched sends nothing at all, and
   * nothing means "has not answered" rather than a status. A main member who
   * answers for one child and leaves the other alone must not thereby declare
   * anything about the second.
   */
  it("leaves a member the form did not answer for untouched", async () => {
    const { asha, ravi, responseToken } = await invited();

    const response = await postForm(responseToken, [
      [`attendance:${asha.id}`, "YES"],
      [`attendance:${ravi.id}`, ""],
    ]);

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("sent=1");

    const answered = await getDb()
      .select({ memberId: rsvpAttendance.familyMemberId })
      .from(rsvpAttendance)
      .where(eq(rsvpAttendance.familyMemberId, asha.id));
    expect(answered).toHaveLength(1);
    const silent = await getDb()
      .select({ memberId: rsvpAttendance.familyMemberId })
      .from(rsvpAttendance)
      .where(eq(rsvpAttendance.familyMemberId, ravi.id));
    expect(silent).toHaveLength(0);
  });

  it("drops a general-link guest's blank name rows rather than refusing", async () => {
    const { event, token } = await generalLink();

    const response = await postForm(token, [
      ["status", "YES"],
      ["partySize", "1"],
      ["attendeeName", "Asha"],
      ["attendeeName", ""],
      ["attendeeName", "   "],
    ]);

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("sent=1");
    const [saved] = await getDb()
      .select()
      .from(rsvps)
      .where(eq(rsvps.eventId, event.id));
    expect(saved.partySize).toBe(1);
  });

  it("sends a general-link guest on to their own response link", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { title: "Block party" });
    const general = deriveToken(
      "event-general",
      event.id,
      event.generalLinkTokenVersion,
    );

    const response = await postForm(general, [
      ["status", "YES"],
      ["partySize", "2"],
      ["householdName", "The Okonkwos"],
    ]);

    expect(response.status).toBe(303);
    const location = response.headers.get("location") ?? "";
    // Their own link, not the general one — coming back on the general link
    // would start a second household.
    expect(location).toMatch(/^\/invite\/[^?]+\?sent=1$/);
    expect(location).not.toContain(general);
  });

  it("sends a broken rule back to the form, naming it, and writes nothing", async () => {
    const { event, token } = await generalLink({ maxPartySize: 4 });

    const response = await postForm(token, [
      ["status", "YES"],
      ["partySize", "9"],
    ]);

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      `/invite/${token}?error=PARTY_SIZE_ABOVE_MAXIMUM`,
    );

    const rows = await getDb()
      .select()
      .from(rsvps)
      .where(eq(rsvps.eventId, event.id));
    expect(rows).toHaveLength(0);
  });

  /**
   * A hand-made post, since the listed-household form carries no such field.
   * The per-person branch of this adapter forwards no party fields at all, so
   * the stray number is dropped at the door and the answer stands on its own —
   * it never reaches the service, which would refuse it outright.
   */
  it("ignores a party size smuggled into a per-person post", async () => {
    const { event, asha, responseToken } = await invited({ maxPartySize: 4 });

    const response = await postForm(responseToken, [
      [`attendance:${asha.id}`, "YES"],
      ["partySize", "9"],
    ]);

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("sent=1");

    const [saved] = await getDb()
      .select()
      .from(rsvps)
      .where(eq(rsvps.eventId, event.id));
    expect(saved.answerShape).toBe("PER_MEMBER");
    expect(saved.partySize).toBeNull();
  });

  it("refuses a post from the household's view link", async () => {
    const { token } = await invited();
    const response = await postForm(token, [["status", "YES"]]);

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain(
      "error=VIEW_LINK_CANNOT_SUBMIT",
    );
  });

  /**
   * With scripting off, choosing "no" cannot fold away the party-size and name
   * fields, so they arrive still holding what they were pre-filled with. A no
   * carries no numbers, and a guest must not be refused over fields that were
   * never relevant to the answer they gave — the same normalisation this
   * form's client code has always done before posting.
   */
  it("accepts a no that still carries the pre-filled numbers", async () => {
    const { event, token } = await generalLink();

    const response = await postForm(token, [
      ["status", "NO"],
      ["partySize", "3"],
      ["attendeeName", "Asha"],
      ["attendeeName", "Ravi"],
    ]);

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("sent=1");

    const [saved] = await getDb()
      .select()
      .from(rsvps)
      .where(eq(rsvps.eventId, event.id));
    expect(saved.status).toBe("NO");
    expect(saved.partySize).toBe(0);
  });

  it("refuses a post with no answer in it", async () => {
    const { responseToken } = await invited();
    const response = await postForm(responseToken, [["partySize", "2"]]);

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("error=STATUS_REQUIRED");
  });

  it("refuses a post against a link that opens nothing", async () => {
    const response = await postForm("not-a-real-token", [
      ["status", "NO"],
    ]);

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain(
      "error=INVITATION_NOT_FOUND",
    );
  });

  it("treats a blank party size as 'not sure yet' rather than zero", async () => {
    const { event, token } = await generalLink();

    const response = await postForm(token, [
      ["status", "MAYBE"],
      ["partySize", ""],
    ]);

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("sent=1");
    const [saved] = await getDb()
      .select()
      .from(rsvps)
      .where(eq(rsvps.eventId, event.id));
    expect(saved.status).toBe("MAYBE");
    expect(saved.partySize).toBeNull();
  });
});

describe("what the page says after a post, with no client code to say it", () => {
  it("confirms a saved answer on the page the redirect lands on", async () => {
    const { asha, responseToken } = await invited();
    await postForm(responseToken, [[`attendance:${asha.id}`, "YES"]]);

    const html = await render(responseToken, { sent: "1" });
    expect(html.toLowerCase()).toContain("saved");
    // And the answer itself is read back, so the confirmation is checkable.
    expect(html).toContain("YES");
  });

  it("explains a refusal in the guest's words, not a code", async () => {
    const { token } = await generalLink({ maxPartySize: 4 });
    const html = await render(token, {
      error: "PARTY_SIZE_ABOVE_MAXIMUM",
    });

    expect(html).toContain('role="alert"');
    expect(html.toLowerCase()).toContain("at most");
    expect(html).not.toContain("PARTY_SIZE_ABOVE_MAXIMUM");
  });

  it("says something useful for a code it does not recognise", async () => {
    const { responseToken } = await invited();
    const html = await render(responseToken, { error: "<script>" });

    expect(html).toContain('role="alert"');
    expect(html).not.toContain("<script>");
  });

  it("still renders without any search params at all", async () => {
    const { responseToken } = await invited();
    const element = await InvitePage({
      params: Promise.resolve({ token: responseToken }),
    });
    expect(renderToStaticMarkup(element)).toContain("Diwali at the Patels");
  });
});

describe("answering for everyone in one post, with no client code", () => {
  async function rowsFor(eventId: string, familyId: string) {
    const [saved] = await getDb()
      .select()
      .from(rsvps)
      .where(and(eq(rsvps.eventId, eventId), eq(rsvps.familyId, familyId)));
    if (!saved) return [];
    return getDb()
      .select()
      .from(rsvpAttendance)
      .where(eq(rsvpAttendance.rsvpId, saved.id));
  }

  it("lets the main member say yes for every active member with the one button", async () => {
    const { event, family, memberLinks } = await invited();
    const main = memberLinks.find((m) => m.isPrimary)!;

    const response = await postForm(main.responseToken, [["everyone", "YES"]]);

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toContain("sent=1");
    const rows = await rowsFor(event.id, family.id);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.status === "YES")).toBe(true);
  });

  it("refuses an ordinary member who posts the same button, and writes nothing", async () => {
    const { event, family, memberLinks } = await invited();
    const other = memberLinks.find((m) => !m.isPrimary)!;

    const response = await postForm(other.responseToken, [["everyone", "YES"]]);

    expect(response.headers.get("location")).toContain(
      "error=CANNOT_ANSWER_FOR_OTHERS",
    );
    expect(await rowsFor(event.id, family.id)).toHaveLength(0);
  });

  it("ignores an everyone value that is not an answer", async () => {
    const { responseToken } = await invited();
    const response = await postForm(responseToken, [["everyone", "PIZZA"]]);
    expect(response.headers.get("location")).toContain("error=STATUS_REQUIRED");
  });
});
