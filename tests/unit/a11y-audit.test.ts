import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import InvitePage from "@/app/invite/[token]/page";
import InvitationNotFound from "@/app/invite/[token]/not-found";
import DashboardPage from "@/app/host/events/[id]/dashboard/page";
import DashboardLoading from "@/app/host/events/[id]/dashboard/loading";
import DashboardError from "@/app/host/events/[id]/dashboard/error";
import HostLayout from "@/app/host/layout";
import VerifyPendingPage from "@/app/verify/page";
import VerifyTokenPage from "@/app/verify/[token]/page";
import FamiliesPage from "@/app/host/families/page";
import FamilyPage from "@/app/host/families/[id]/page";
import InvitationsPage from "@/app/host/events/[id]/invitations/page";
import AccountsPage from "@/app/admin/accounts/page";
import {
  inviteByEmailAction,
  inviteFamiliesAction,
} from "@/app/host/events/[id]/invitations/actions";
import { listInvitations } from "@/services/invitations";
import {
  VERIFICATION_TTL_MS,
  issueVerification,
} from "@/services/email-verification";
import { submitRsvp } from "@/services/submit-rsvp";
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
 * The automated WCAG 2.2 AA audit: every page of this application, in every
 * state it can be rendered in.
 *
 * KAN-22 built it over the two pages it was scoped to — the public invitation
 * page and the host dashboard. KAN-38 extended it to the rest, and in doing so
 * **pulled the scattered audits back into this one file**. Before that, three
 * other test files each ran `auditMarkup` over a page or two of their own, and
 * the named CI step ran only this one — so a page could be audited and the
 * audit could still not be part of the thing called "the accessibility check".
 * One audit nobody has to remember to run beats four.
 *
 * Pages covered, and where each page's *other* assertions still live:
 *
 * | Page | Behaviour asserted in |
 * |---|---|
 * | `/invite/[token]` | `invite-page.test.ts`, `invite-presentation.test.ts` |
 * | `/host/events/[id]/dashboard` | `dashboard-page.test.ts` |
 * | `/verify`, `/verify/[token]` | `verify-pages.test.ts`, `tests/api/verify-page.test.ts` |
 * | `/host/families`, `/host/families/[id]` | `family-pages.test.ts` |
 * | `/host/events/[id]/invitations` | `invitation-pages.test.ts` |
 * | `/admin/accounts` | `admin-pages.test.ts` |
 * | the host layout's navigation | `host-nav.test.ts` |
 *
 * Not covered, and deliberately: `/signin` and `/signup` (KAN-17 is editing
 * them this wave) and the event create/edit form and the invitation page's
 * description rendering (KAN-24's). What was found in them by reading is at
 * the bottom of `docs/a11y/wcag-2.2-aa.md`.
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

/**
 * The cookie jar. `written` is a real one rather than a stub because KAN-41's
 * quick-add report travels in a cookie the action sets and the page reads back
 * — see `host/events/[id]/invitations/report` for why it is not in the URL — so
 * a jar that could not hold it could not render that state to audit at all.
 */
const jar = vi.hoisted(() => ({
  token: null as string | null,
  written: new Map<string, string>(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      if (name === "rsvp_session") {
        return jar.token ? { name, value: jar.token } : undefined;
      }
      const value = jar.written.get(name);
      return value === undefined ? undefined : { name, value };
    },
    set: (name: string, value: string) => {
      jar.written.set(name, value);
    },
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

type Search = Record<string, string | string[] | undefined>;

/** The pages KAN-38 added, each rendered the way Next would render it. */
async function verifyPending(
  sessionToken: string,
  search: Search = {},
): Promise<string> {
  jar.token = sessionToken;
  return renderToStaticMarkup(
    await VerifyPendingPage({ searchParams: Promise.resolve(search) }),
  );
}

async function verifyToken(token: string): Promise<string> {
  return renderToStaticMarkup(
    await VerifyTokenPage({ params: Promise.resolve({ token }) }),
  );
}

async function families(
  sessionToken: string,
  search: Search = {},
): Promise<string> {
  jar.token = sessionToken;
  return renderToStaticMarkup(
    await FamiliesPage({ searchParams: Promise.resolve(search) }),
  );
}

async function household(
  familyId: string,
  sessionToken: string,
  search: Search = {},
): Promise<string> {
  jar.token = sessionToken;
  return renderToStaticMarkup(
    await FamilyPage({
      params: Promise.resolve({ id: familyId }),
      searchParams: Promise.resolve(search),
    }),
  );
}

async function invitations(
  eventId: string,
  sessionToken: string,
  search: Search = {},
): Promise<string> {
  jar.token = sessionToken;
  return renderToStaticMarkup(
    await InvitationsPage({
      params: Promise.resolve({ id: eventId }),
      searchParams: Promise.resolve(search),
    }),
  );
}

async function accounts(sessionToken: string, search: Search = {}): Promise<string> {
  jar.token = sessionToken;
  return renderToStaticMarkup(
    await AccountsPage({ searchParams: Promise.resolve(search) }),
  );
}

/**
 * Where a server action sent the caller. `redirect()` works by throwing, and
 * Next encodes the destination into the thrown error's `digest`; reading it is
 * the only way to observe a redirect outside a real request.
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

function formData(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  return data;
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
  const asha = await createFamilyMember(family.id, { name: "Asha" });
  const ravi = await createFamilyMember(family.id, { name: "Ravi" });
  const { token, responseToken, linkFor } = await createInvitation(
    event.id,
    family.id,
  );
  // Asha is the main member, so her form asks about the whole household;
  // Ravi's asks about himself alone, and both are audited below.
  return { host, event, family, asha, ravi, token, responseToken, linkFor };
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

  /*
    KAN-45: the states a household is actually in a day after invitations go
    out — some of us answered, some have not — seen by each kind of holder.
  */
  describe("per-person answers", () => {
    async function partlyAnswered() {
      const h = await invitedHousehold();
      await submitRsvp({
        token: h.responseToken,
        attendance: [{ memberId: h.asha.id, status: "YES" }],
      });
      return h;
    }

    it("is clean for the main member, partly answered, with the one-tap control", async () => {
      const { responseToken } = await partlyAnswered();
      await expectNoViolations(
        "invitation page, main member, partly answered",
        await invite(responseToken),
      );
    });

    it("is clean for an ordinary member, who sees the rest and why they cannot set them", async () => {
      const { ravi, linkFor } = await partlyAnswered();
      await expectNoViolations(
        "invitation page, ordinary member, partly answered",
        await invite(linkFor(ravi.id)!),
      );
    });

    it("is clean for an ordinary member before anybody has answered", async () => {
      const { ravi, linkFor } = await invitedHousehold();
      await expectNoViolations(
        "invitation page, ordinary member, nobody answered",
        await invite(linkFor(ravi.id)!),
      );
    });

    it("is clean for an ordinary member on the saved confirmation", async () => {
      const { ravi, linkFor } = await partlyAnswered();
      await expectNoViolations(
        "invitation page, ordinary member, saved",
        await invite(linkFor(ravi.id)!, { sent: "1" }),
      );
    });

    it("is clean for an ordinary member refused for answering for others", async () => {
      const { ravi, linkFor } = await partlyAnswered();
      await expectNoViolations(
        "invitation page, ordinary member, refused",
        await invite(linkFor(ravi.id)!, { error: "CANNOT_ANSWER_FOR_OTHERS" }),
      );
    });

    it("is clean on the view-only link when only some have answered", async () => {
      const { token } = await partlyAnswered();
      await expectNoViolations(
        "invitation page, view link, partly answered",
        await invite(token),
      );
    });

    it("is clean when everyone has answered", async () => {
      const { ravi, asha, responseToken, linkFor } = await invitedHousehold();
      await submitRsvp({
        token: responseToken,
        attendance: [
          { memberId: asha.id, status: "YES" },
          { memberId: ravi.id, status: "MAYBE" },
        ],
      });
      await expectNoViolations(
        "invitation page, everyone answered",
        await invite(linkFor(ravi.id)!),
      );
    });

    it("is clean for a member once the deadline has passed", async () => {
      const { ravi, linkFor } = await invitedHousehold({
        rsvpDeadline: new Date("2020-01-01T00:00:00Z"),
      });
      await expectNoViolations(
        "invitation page, member, deadline passed",
        await invite(linkFor(ravi.id)!),
      );
    });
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

  const allSay = (
    members: { id: string }[],
    status: "YES" | "NO" | "MAYBE",
  ) => ({ attendance: members.map((m) => ({ memberId: m.id, status })) });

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

    const patels = await household(event.id, "The Patels", [
      "Asha",
      "Ravi",
      "Mira",
      "Dev",
    ]);
    const okonkwos = await household(event.id, "The Okonkwos", ["Ada"]);
    const lindqvists = await household(event.id, "The Lindqvists", [
      "Elsa",
      "Astrid",
      "Nils",
    ]);
    await household(event.id, "The Novaks");

    await respond(patels.responseToken, {
      ...allSay(patels.members, "YES"),
      message: "Bringing dessert.",
    });
    await respond(okonkwos.responseToken, allSay(okonkwos.members, "NO"));
    await respond(lindqvists.responseToken, allSay(lindqvists.members, "MAYBE"));

    // KAN-46's new states, so every one of them is in the audited page: a
    // household partly answered, one with a retired member who had answered,
    // and an unlisted guest whose row is a typed number.
    const bergs = await household(event.id, "The Bergs", ["Olga", "Sven", "Liv"]);
    await respond(bergs.responseToken, {
      attendance: [{ memberId: bergs.members[0].id, status: "YES" }],
    });
    const lunds = await household(event.id, "The Lunds", ["Inge", "Per"]);
    await respond(lunds.responseToken, allSay(lunds.members, "YES"));
    const { getDb } = await import("@/db/client");
    const { familyMembers } = await import("@/db/schema");
    const { eq } = await import("drizzle-orm");
    await getDb()
      .update(familyMembers)
      .set({ isActive: false })
      .where(eq(familyMembers.id, lunds.members[1].id));
    const { deriveToken } = await import("@/lib/tokens");
    await respond(
      deriveToken("event-general", event.id, event.generalLinkTokenVersion),
      { status: "YES", partySize: 3, householdName: "The Okonkwo Cousins" },
    );

    return { host, event };
  }

  it("is clean with the partly-answered filter applied", async () => {
    const { host, event } = await populated();
    const html = await dashboard(event.id, host.token, { status: "PARTIAL" });
    expect(html).toContain("The Bergs");
    await expectNoViolations("dashboard, partly answered filter", html);
  });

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
 * The host's navigation bar, which wraps every host page below.
 *
 * Moved here from `host-nav.test.ts` by KAN-38: it was audited, correctly, in
 * the file about the nav — and the named CI step did not run that file. The
 * nav's behaviour assertions stay where they are.
 */
describe("the host navigation meets WCAG 2.2 AA (automated)", () => {
  async function nav(sessionToken: string | null): Promise<string> {
    jar.token = sessionToken;
    return renderToStaticMarkup(await HostLayout({ children: null }));
  }

  /*
    A bare bar is not a document, and axe's document-level rules would fire on
    the fragment rather than on anything real. Those are covered on the pages
    themselves, which are rendered whole.
  */
  const fragment = {
    "landmark-one-main": "a layout fragment is not a whole document",
    "page-has-heading-one": "a layout fragment is not a whole document",
    region: "the page beneath supplies the main landmark",
  };

  it("is clean for a signed-in host", async () => {
    const host = await createUser();
    await expectNoViolations("host nav", await nav(host.token), fragment);
  });

  it("is clean with the unverified-account banner showing", async () => {
    const host = await createUser({ verified: false });
    await expectNoViolations(
      "host nav, unverified banner",
      await nav(host.token),
      fragment,
    );
  });

  it("is clean for a signed-out visitor, who gets no bar at all", async () => {
    await expectNoViolations("host nav, signed out", await nav(null), fragment);
  });
});

/**
 * The two verification screens (KAN-16).
 *
 * `/verify` is where a gated host is sent, so its three outcome notes are the
 * states that matter: a link on its way, a refusal for asking too often, and
 * "already confirmed". Each is the result of a form the person just submitted,
 * which is why each has to be *announced* and not merely appear.
 */
describe("the verification pages meet WCAG 2.2 AA (automated)", () => {
  it("is clean waiting for a link", async () => {
    const user = await createUser({ verified: false });
    await expectNoViolations("/verify, waiting", await verifyPending(user.token));
  });

  it("is clean having just sent another link", async () => {
    const user = await createUser({ verified: false });
    await expectNoViolations(
      "/verify, link sent",
      await verifyPending(user.token, { sent: "1" }),
    );
  });

  it("is clean refusing to send yet another", async () => {
    const user = await createUser({ verified: false });
    await expectNoViolations(
      "/verify, rate limited",
      await verifyPending(user.token, { sent: "rate_limited" }),
    );
  });

  it("is clean saying the address was already confirmed", async () => {
    const user = await createUser({ verified: false });
    await expectNoViolations(
      "/verify, nothing sent",
      await verifyPending(user.token, { sent: "already" }),
    );
  });

  it("is clean for somebody who is already verified", async () => {
    const user = await createUser();
    await expectNoViolations(
      "/verify, already confirmed",
      await verifyPending(user.token),
    );
  });

  it("is clean on each of the four link outcomes", async () => {
    const good = await createUser({ verified: false });
    const token = await issueVerification(good.id);
    await expectNoViolations("/verify/[token], confirmed", await verifyToken(token));
    await expectNoViolations("/verify/[token], already used", await verifyToken(token));

    const stale = await createUser({ verified: false });
    await expectNoViolations(
      "/verify/[token], expired",
      await verifyToken(
        await issueVerification(
          stale.id,
          new Date(Date.now() - VERIFICATION_TTL_MS - 60_000),
        ),
      ),
    );

    await expectNoViolations(
      "/verify/[token], opens nothing",
      await verifyToken("a-token-nobody-ever-held"),
    );
  });
});

/**
 * The household pages (KAN-26).
 *
 * These carry other people's contact details — a relative's email address and
 * phone number, read out of a list — and they are the page in this app with
 * the most repeated controls: an Edit and a Remove per member, nine times over
 * for a large family. A control list that says "Edit" nine times gives a
 * screen-reader user nothing to steer by, so the names are asserted below as
 * well as audited here.
 */
describe("the household pages meet WCAG 2.2 AA (automated)", () => {
  async function patels(owner: { id: string }) {
    const family = await createFamily(owner.id, { name: "The Patels" });
    const ravi = await createFamilyMember(family.id, {
      name: "Ravi",
      email: "ravi@example.test",
      phone: "+1 555 0100",
      relationship: "Father",
    });
    await createFamilyMember(family.id, { name: "Asha", email: null });
    await createFamilyMember(family.id, {
      name: "Mira",
      email: "mira@example.test",
      isActive: false,
    });
    return { family, ravi };
  }

  it("is clean with no households yet", async () => {
    const host = await createUser();
    await expectNoViolations("households, empty", await families(host.token));
  });

  it("is clean with a household listed", async () => {
    const host = await createUser();
    await patels(host);
    await expectNoViolations("households, populated", await families(host.token));
  });

  it("is clean on each refusal the list can show", async () => {
    const host = await createUser();
    for (const error of ["name", "missing", "forbidden"]) {
      await expectNoViolations(
        `households, error=${error}`,
        await families(host.token, { error }),
      );
    }
  });

  it("is clean confirming a household was deleted", async () => {
    const host = await createUser();
    await expectNoViolations(
      "households, deleted",
      await families(host.token, { deleted: "1" }),
    );
  });

  it("is clean on one household, members and all", async () => {
    const host = await createUser();
    const { family } = await patels(host);
    await expectNoViolations(
      "household, populated",
      await household(family.id, host.token),
    );
  });

  it("is clean with nobody in the household yet", async () => {
    const host = await createUser();
    const family = await createFamily(host.id, { name: "The Novaks" });
    await expectNoViolations(
      "household, no members",
      await household(family.id, host.token),
    );
  });

  it("is clean with one member's edit form open", async () => {
    const host = await createUser();
    const { family, ravi } = await patels(host);
    await expectNoViolations(
      "household, editing a member",
      await household(family.id, host.token, { editing: ravi.id }),
    );
  });

  it("is clean asking whether to delete the whole household", async () => {
    const host = await createUser();
    const { family } = await patels(host);
    await expectNoViolations(
      "household, confirming delete",
      await household(family.id, host.token, { confirm: "delete" }),
    );
  });

  it("is clean on each outcome note and each refusal", async () => {
    const host = await createUser();
    const { family, ravi } = await patels(host);

    for (const search of [
      { error: "name" },
      { error: "email" },
      { error: "phone" },
      { error: "relationship" },
      { error: "missing" },
      { retired: ravi.id },
      { removed: "1" },
      { added: ravi.id },
      { saved: ravi.id },
      { saved: "name" },
    ]) {
      await expectNoViolations(
        `household, ${JSON.stringify(search)}`,
        await household(family.id, host.token, search),
      );
    }
  });

  /**
   * The not-found state is a page too, and it was the one broken state found
   * on these screens: it was a `CardTitle`, which is an `h3`, with no `h1`
   * anywhere above it — so the page a host lands on after following a stale
   * link had no heading and jumped a level on arrival.
   */
  it("is clean on a household that does not exist", async () => {
    const host = await createUser();
    const stranger = await createUser();
    const { family } = await patels(stranger);

    await expectNoViolations(
      "household, not yours",
      await household(family.id, host.token),
    );
    await expectNoViolations(
      "household, bad id",
      await household("not-a-uuid", host.token),
    );
  });
});

/**
 * The invitation screen (KAN-27).
 *
 * Moved here from `invitation-pages.test.ts`, with the states it was missing:
 * the one with no general link, which is where its heading outline broke.
 */
describe("the invitation screen meets WCAG 2.2 AA (automated)", () => {
  async function invitedTo(eventOverrides: Parameters<typeof createEvent>[1] = {}) {
    const host = await createUser({ email: "host@example.test" });
    const event = await createEvent(host.id, {
      title: "Diwali at the Patels",
      ...eventOverrides,
    });
    const family = await createFamily(host.id, { name: "The Patels" });
    await createFamilyMember(family.id, { name: "Ravi", email: "ravi@example.test" });
    await createFamilyMember(family.id, { name: "Asha", email: null });

    jar.token = host.token;
    await redirectOf(() =>
      inviteFamiliesAction(formData({ eventId: event.id, familyId: family.id })),
    );

    const guests = await listInvitations(event.id, host.id);
    if (!guests.ok) throw new Error("expected the guest list");
    return { host, event, family, invitation: guests.value[0] };
  }

  it("is clean with nobody invited yet", async () => {
    const host = await createUser();
    const event = await createEvent(host.id);
    await createFamily(host.id, { name: "The Patels" });
    await expectNoViolations(
      "invitations, nobody invited",
      await invitations(event.id, host.token),
    );
  });

  it("is clean with a household invited, a gap, and both links shown", async () => {
    const { host, event } = await invitedTo();
    await expectNoViolations(
      "invitations, populated",
      await invitations(event.id, host.token),
    );
  });

  /**
   * The state the heading outline broke in. An event with no general link
   * draws no "The public link" section, so the first heading after the `h1`
   * was the `h3` inside the "Invite households" card — a skipped level, and
   * the only way a screen-reader user navigates a page of forty controls.
   */
  it("is clean on an event with no general link", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, {
      generalLinkTokenHash: null,
      generalLinkTokenVersion: 0,
    });
    await createFamily(host.id, { name: "The Patels" });
    await expectNoViolations(
      "invitations, no general link",
      await invitations(event.id, host.token),
    );
  });

  it("is clean while confirming a revoke", async () => {
    const { host, event, invitation } = await invitedTo();
    await expectNoViolations(
      "invitations, confirming a revoke",
      await invitations(event.id, host.token, { revoke: invitation.id }),
    );
  });

  it("is clean once a household is revoked", async () => {
    const { host, event } = await invitedTo();
    await expectNoViolations(
      "invitations, revoked",
      await invitations(event.id, host.token, { revoked: "1" }),
    );
  });

  it("is clean having just sent invitations", async () => {
    const { host, event } = await invitedTo();
    await expectNoViolations(
      "invitations, sent",
      await invitations(event.id, host.token, { sent: "1" }),
    );
  });

  it("is clean on each refusal", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { status: "CANCELLED" });
    await createFamily(host.id, { name: "The Patels" });
    for (const error of ["cancelled", "unverified", "none-chosen", "missing"]) {
      await expectNoViolations(
        `invitations, error=${error}`,
        await invitations(event.id, host.token, { error }),
      );
    }
  });

  it("is clean when every household has already been invited", async () => {
    const { host, event } = await invitedTo();
    await expectNoViolations(
      "invitations, all invited",
      await invitations(event.id, host.token),
    );
  });

  /**
   * KAN-41's quick-add box and the panel that reports what became of the
   * addresses. The panel is the state worth auditing: it is a `role="status"`
   * that takes focus, holding up to four lists of other people's households,
   * and it is the only place the host is told that an address matched a
   * household they already had.
   */
  describe("the quick-add box", () => {
    it("is clean reporting all five outcomes at once", async () => {
      const host = await createUser({ email: "host@example.test" });
      const event = await createEvent(host.id, { title: "Diwali at ours" });

      // A household holding one of the addresses, not yet invited: a match.
      const patels = await createFamily(host.id, { name: "The Patels" });
      await createFamilyMember(patels.id, {
        name: "Ravi",
        email: "ravi@example.test",
      });

      // And one already on the guest list.
      const okonkwos = await createFamily(host.id, { name: "The Okonkwos" });
      await createFamilyMember(okonkwos.id, {
        name: "Ada",
        email: "ada@example.test",
      });
      jar.token = host.token;
      await redirectOf(() =>
        inviteFamiliesAction(
          formData({ eventId: event.id, familyId: okonkwos.id }),
        ),
      );

      const destination = await redirectOf(() =>
        inviteByEmailAction(
          formData({
            eventId: event.id,
            addresses: [
              "ravi@example.test", // matched
              "ada@example.test", // already invited
              "sam@example.test", // created
              "SAM@example.test", // repeated
              "nope(at)example.test", // rejected
            ].join("\n"),
          }),
        ),
      );
      const nonce =
        new URL(destination, "http://localhost").searchParams.get("report") ??
        "";

      await expectNoViolations(
        "invitations, quick-add report",
        await invitations(event.id, host.token, { report: nonce }),
      );
    });

    it("is clean on each refusal that belongs to the box", async () => {
      const host = await createUser();
      const event = await createEvent(host.id);
      for (const error of ["no-addresses", "too-many", "forbidden"]) {
        await expectNoViolations(
          `invitations, error=${error}`,
          await invitations(event.id, host.token, { error }),
        );
      }
    });
  });
});

/**
 * The account directory (KAN-18).
 *
 * Moved here from `admin-pages.test.ts`. This page is a list of every
 * registered email address with a role control beside each one, so it is the
 * clearest case of the repeated-name problem: a "Role" select and a "Change
 * role" button per account, identical to each other in a control list.
 */
describe("the account directory meets WCAG 2.2 AA (automated)", () => {
  it("is clean for an ADMIN, who sees a control on every row but their own", async () => {
    const admin = await createUser({ role: "ADMIN", email: "boss@example.test" });
    await createUser({ role: "USER", email: "member@example.test" });
    await createUser({ role: "MANAGER", email: "manager@example.test" });
    await expectNoViolations("accounts, as ADMIN", await accounts(admin.token));
  });

  it("is clean for a MANAGER, who sees no controls", async () => {
    const manager = await createUser({ role: "MANAGER" });
    await createUser({ role: "USER" });
    await expectNoViolations("accounts, as MANAGER", await accounts(manager.token));
  });

  it("is clean in the refusal a USER gets", async () => {
    const user = await createUser({ role: "USER" });
    await createUser({ role: "ADMIN" });
    await expectNoViolations("accounts, refused", await accounts(user.token));
  });

  it("is clean on each refusal a role change can produce", async () => {
    const admin = await createUser({ role: "ADMIN" });
    await createUser({ role: "USER", email: "member@example.test" });
    for (const error of [
      "forbidden",
      "not_found",
      "cannot_change_own_role",
      "invalid",
    ]) {
      await expectNoViolations(
        `accounts, error=${error}`,
        await accounts(admin.token, { error }),
      );
    }
  });

  it("is clean having just changed somebody's role", async () => {
    const admin = await createUser({ role: "ADMIN" });
    await createUser({ role: "USER", email: "member@example.test" });
    await expectNoViolations(
      "accounts, role changed",
      await accounts(admin.token, { changed: "member@example.test" }),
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
  /**
   * The event's general link, which is the one form that still asks a guest to
   * type a number and a list of names — a listed household's people are known,
   * so it is asked about them one at a time instead. The party-size assertions
   * below moved here with the field.
   */
  async function generalLink(
    overrides: Parameters<typeof createEvent>[1] = {},
  ) {
    const host = await createUser();
    const event = await createEvent(host.id, {
      title: "Street party",
      maxPartySize: 8,
      ...overrides,
    });
    const { deriveToken } = await import("@/lib/tokens");
    return deriveToken(
      "event-general",
      event.id,
      event.generalLinkTokenVersion,
    );
  }

  it("attaches the help text to its field rather than leaving it adjacent", async () => {
    const html = await invite(await generalLink());

    // "Including yourself" is the sentence the whole party-size rule rests on.
    expect(html).toMatch(/id="partySize-help"/);
    expect(html).toMatch(
      /<(select|input)[^>]*id="partySize"[^>]*aria-describedby="partySize-help"/,
    );
    expect(html).toMatch(/id="message-help"/);
  });

  it("attaches each person's help text to that person's own answer", async () => {
    const { asha, ravi, responseToken } = await invitedHousehold();
    const html = await invite(responseToken);

    // One group per person, each describing itself with its own sentence. A
    // single shared help text would read "Choose one" under four names and
    // tell a screen-reader user nothing about which person they are answering
    // for.
    for (const member of [asha, ravi]) {
      expect(html).toContain(`id="status-help-${member.id}"`);
      expect(html).toContain(
        `aria-describedby="status-help-${member.id}"`,
      );
    }
    expect(html).toMatch(/id="message-help"/);
  });

  it("marks the field a refusal is about, and points it at the words", async () => {
    const html = await invite(await generalLink(), {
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
    // Nor on the form that does have the fields a refusal can be about.
    expect(
      await invite(await generalLink(), { error: "RATE_LIMITED" }),
    ).not.toContain('aria-invalid="true"');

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
    const html = await invite(await generalLink());

    // Two legends: the answer, and who is coming. Not one per single field —
    // a fieldset with no legend is a group with no name.
    const legends = html.match(/<legend/g) ?? [];
    const fieldsets = html.match(/<fieldset/g) ?? [];
    expect(legends).toHaveLength(2);
    expect(fieldsets).toHaveLength(2);

    /*
      Every positional name row says which person it is. A general-link guest
      starts with one row and adds more as they raise the number, so one row is
      what renders here — the name is positional, which is the only thing it can
      be when nobody has listed these people.
    */
    expect(html).toContain('aria-label="Name of person 1"');
    expect(html).not.toContain('aria-label="Name of person"');
  });

  /**
   * The listed household's form is a column of identical radio dials, so the
   * only thing that makes it readable aloud is the legend on each group being
   * the person's name: "Aarav Patel, Coming, Not coming, Maybe".
   */
  it("names each person's group with that person's name, and groups nothing else", async () => {
    const html = await invite((await invitedHousehold()).responseToken);

    // One group per person asked about, plus none for the single fields.
    const legends = html.match(/<legend/g) ?? [];
    const fieldsets = html.match(/<fieldset/g) ?? [];
    expect(legends).toHaveLength(2);
    expect(fieldsets).toHaveLength(2);

    // The holder's own row says so, because answering for yourself and
    // answering for a relative are different acts.
    expect(html).toContain("Asha (you)");
    expect(html).toContain("Ravi");
    // And no party-size field anywhere: a control the server would refuse.
    expect(html).not.toMatch(/id="partySize"/);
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
 * What KAN-38 changed on the remaining pages, asserted one at a time.
 *
 * Same reasoning as the block above: the audit says there is *a* name, *a*
 * heading, *an* association. It cannot say whether the name is the right name,
 * and "Edit" nine times in a row is a page that passes every rule axe has and
 * is still unnavigable. These are also the assertions a later restyle would
 * break silently — moving a `span`, or swapping an `h2` back to a `CardTitle`,
 * costs nothing that any rule notices.
 */
describe("what the accessibility pass fixed on the remaining pages", () => {
  async function peopled() {
    const host = await createUser();
    const family = await createFamily(host.id, { name: "The Patels" });
    const ravi = await createFamilyMember(family.id, {
      name: "Ravi",
      email: "ravi@example.test",
      phone: "+1 555 0100",
      relationship: "Father",
    });
    await createFamilyMember(family.id, { name: "Asha", email: null });
    return { host, family, ravi };
  }

  it("names every control on a member's row for that member", async () => {
    const { host, family } = await peopled();
    const html = await household(family.id, host.token);

    expect(html).toContain('aria-label="Edit Ravi"');
    expect(html).toContain('aria-label="Remove Ravi from this household"');
    expect(html).toContain('aria-label="Edit Asha"');
    expect(html).toContain('aria-label="Remove Asha from this household"');

    // And the point of all of it: no two controls left with the same name.
    const names = [...html.matchAll(/aria-label="([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(names).size).toBe(names.length);
  });

  it("names the edit form and its save button for the member being edited", async () => {
    const { host, family, ravi } = await peopled();
    const html = await household(family.id, host.token, { editing: ravi.id });

    expect(html).toMatch(/<form[^>]*aria-label="Edit Ravi"/);
    expect(html).toContain('aria-label="Save changes to Ravi"');
    expect(html).toContain('aria-label="Cancel editing Ravi"');
  });

  it("says which contact detail is which, without showing the labels", async () => {
    const { host, family } = await peopled();
    const html = await household(family.id, host.token);

    // A `dt` per value, hidden visually and present to a screen reader.
    for (const label of ["Email", "Phone", "Relationship"]) {
      expect(html).toContain(`<dt class="sr-only">${label}</dt>`);
    }
    expect(html).toContain("+1 555 0100");
  });

  it("names the confirmation before deleting a whole household", async () => {
    const { host, family } = await peopled();
    const html = await household(family.id, host.token, { confirm: "delete" });

    expect(html).toMatch(
      /role="group"[^>]*aria-label="Confirm deleting The Patels"|aria-label="Confirm deleting The Patels"[^>]*role="group"/,
    );
  });

  /**
   * The outline, asserted as levels rather than by eye. Each of these pages
   * had an `h1` followed immediately by a card whose `CardTitle` renders an
   * `h3`, which is a level skipped on arrival.
   */
  it("gives each page's first section an h2 and not an h3", async () => {
    const { host, family } = await peopled();

    const list = await families(host.token);
    expect(list).toMatch(/<h2[^>]*>New household<\/h2>/);
    expect(list).not.toMatch(/<h3[^>]*>New household<\/h3>/);

    const one = await household(family.id, host.token);
    expect(one).toMatch(/<h2[^>]*>Household name<\/h2>/);
    expect(one).toMatch(/<h2[^>]*>Add a member<\/h2>/);
  });

  it("gives the household-not-found page an h1 of its own", async () => {
    const host = await createUser();
    const stranger = await createUser();
    const family = await createFamily(stranger.id, { name: "Not yours" });

    const html = await household(family.id, host.token);
    expect(html).toMatch(/<h1[^>]*>Household not found<\/h1>/);
    // And it does not leak the household's name while refusing to show it.
    expect(html).not.toContain("Not yours");
  });

  it("announces a refusal by taking focus, not only by colouring it red", async () => {
    const host = await createUser();
    const html = await families(host.token, { error: "name" });

    expect(html).toMatch(/role="alert"/);
    expect(html).toMatch(/tabindex="-1"[^>]*autofocus|autofocus[^>]*tabindex="-1"/);
  });

  it("announces an outcome note the same way, and a standing fact not at all", async () => {
    const host = await createUser();
    const outcome = await families(host.token, { deleted: "1" });
    expect(outcome).toMatch(/role="status"/);
    expect(outcome).toMatch(/tabindex="-1"[^>]*autofocus|autofocus[^>]*tabindex="-1"/);

    /*
      A MANAGER's "you may read this but not change it" is a fact about the
      page, not the outcome of anything they did. Taking focus for it would
      move the caret off the top of a page they have not read yet.
    */
    const manager = await createUser({ role: "MANAGER" });
    await createUser({ role: "USER" });
    const standing = await accounts(manager.token);
    expect(standing).toMatch(/role="status"/);
    expect(standing).not.toContain("autofocus");
  });

  it("announces every outcome on /verify, including the rate-limit refusal", async () => {
    const user = await createUser({ verified: false });

    for (const state of ["1", "rate_limited", "already"]) {
      const html = await verifyPending(user.token, { sent: state });
      expect(
        html,
        `/verify?sent=${state} does not take focus`,
      ).toMatch(/tabindex="-1"[^>]*autofocus|autofocus[^>]*tabindex="-1"/);
    }

    // The refusal is an alert; the two confirmations are status.
    expect(await verifyPending(user.token, { sent: "rate_limited" })).toContain(
      'role="alert"',
    );
    expect(await verifyPending(user.token, { sent: "1" })).toContain(
      'role="status"',
    );

    // Nothing to announce on arrival, so nothing takes focus.
    expect(await verifyPending(user.token)).not.toContain("autofocus");
  });

  it("names each account's role control and its button for that account", async () => {
    const admin = await createUser({ role: "ADMIN", email: "boss@example.test" });
    await createUser({ role: "USER", email: "member@example.test" });
    await createUser({ role: "USER", email: "other@example.test" });

    const html = await accounts(admin.token);

    expect(html).toContain('aria-label="Change role for member@example.test"');
    expect(html).toContain('aria-label="Change role for other@example.test"');
    // The visible word is still the start of the label, for voice control.
    expect(html).toMatch(
      /<label[^>]*for="role-[^"]+"[^>]*>Role<span class="sr-only"> for member@example\.test<\/span><\/label>/,
    );
  });

  it("names the re-send button on each household, and says which address was emailed", async () => {
    const host = await createUser({ email: "host@example.test" });
    const event = await createEvent(host.id, { title: "Diwali" });
    const family = await createFamily(host.id, { name: "The Patels" });
    await createFamilyMember(family.id, { name: "Ravi", email: "ravi@example.test" });

    jar.token = host.token;
    await redirectOf(() =>
      inviteFamiliesAction(formData({ eventId: event.id, familyId: family.id })),
    );

    const html = await invitations(event.id, host.token);

    expect(html).toContain('aria-label="Re-send invitation to The Patels"');
    expect(html).toContain('<span class="sr-only">emailed at </span>');
    /*
      KAN-22's copy buttons, still named. There is one response link per person
      now, so its accessible name has to say whose as well as which household's
      — "Copy response link" alone would be a column of identical entries in a
      screen reader's button list, which is the mix-up this screen exists to
      prevent (SC 2.4.6).
    */
    expect(html).toContain('aria-label="Copy view link for The Patels"');
    expect(html).toContain(
      'aria-label="Copy response link for Ravi in The Patels"',
    );
  });

  it("names the invite-again button on a household that was revoked", async () => {
    const host = await createUser({ email: "host@example.test" });
    const event = await createEvent(host.id);
    const family = await createFamily(host.id, { name: "The Patels" });
    await createFamilyMember(family.id, { name: "Ravi", email: "ravi@example.test" });

    jar.token = host.token;
    await redirectOf(() =>
      inviteFamiliesAction(formData({ eventId: event.id, familyId: family.id })),
    );
    const guests = await listInvitations(event.id, host.id);
    if (!guests.ok) throw new Error("expected the guest list");

    const { revokeInvitationAction } = await import(
      "@/app/host/events/[id]/invitations/actions"
    );
    jar.token = host.token;
    await redirectOf(() =>
      revokeInvitationAction(
        formData({ eventId: event.id, invitationId: guests.value[0].id }),
      ),
    );

    const html = await invitations(event.id, host.token);
    expect(html).toContain('aria-label="Invite again: The Patels"');
  });
});

/**
 * The named CI step runs every audit there is.
 *
 * `pnpm test:a11y` is a list of filenames, and the audits do not all live in
 * one file. KAN-22 wrote one here; three more then appeared in the test files
 * of the pages they audited, which is a perfectly reasonable place for them
 * and meant the step named "Accessibility — WCAG 2.2 AA audit" was running a
 * third of the audits in the repo. KAN-38 pulled those three in, and KAN-17
 * landed two more on the same day, in its own files, for the same good reason.
 *
 * So the convention does not hold and a rule that depends on everyone
 * remembering it is not a rule. This asserts the invariant that actually
 * matters instead — **every file that runs the audit is in the step that
 * claims to run the audit** — and leaves the choice of file to whoever is
 * writing the test. It fails on the next one that is forgotten, with the
 * filename in the message, which is the only form of this that works.
 *
 * It does not run axe and it is not about a page. It is here because this is
 * the file somebody reads when they are thinking about the audit.
 */
describe("the audit is wired into the step that names it", () => {
  it("runs every test file that calls the audit", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const { join, posix } = await import("node:path");

    const root = join(import.meta.dirname, "..", "..");
    const script: string = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    ).scripts["test:a11y"];

    const auditing: string[] = [];
    for (const dir of ["unit", "api"]) {
      const here = join(root, "tests", dir);
      for (const name of readdirSync(here)) {
        if (!name.endsWith(".test.ts")) continue;
        const source = readFileSync(join(here, name), "utf8");
        // The import, not a mention in a comment.
        if (/^import\s[^;]*\bauditMarkup\b/m.test(source)) {
          auditing.push(posix.join("tests", dir, name));
        }
      }
    }

    // A sanity floor: if the detection breaks, this test must not pass empty.
    expect(auditing.length).toBeGreaterThan(1);

    const missing = auditing.filter((file) => !script.includes(file));
    expect(
      missing,
      missing.length === 0
        ? ""
        : `These files run the accessibility audit and \`pnpm test:a11y\` does not run them, ` +
          `so CI's accessibility step does not cover them:\n` +
          missing.map((f) => `  ${f}`).join("\n") +
          `\n\nAdd them to the \`test:a11y\` script in package.json, or move their ` +
          `audits into tests/unit/a11y-audit.test.ts.`,
    ).toEqual([]);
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

  /**
   * The two faults the audit was *not* catching until KAN-38, and the reason
   * this whole block exists.
   *
   * `page-has-heading-one` and `landmark-one-main` were named in the rule list
   * and ran on every page, and neither could ever report anything: axe's
   * modal check calls `document.elementsFromPoint`, jsdom has no such method,
   * the check threw, and axe recorded an internal error and moved on. No
   * violation, no incomplete, no noise — a page with no `h1` was reported
   * clean for the whole of KAN-22's life. A rule that runs is not the same
   * thing as a criterion that is checked, and the only way to know which you
   * have is to break the page on purpose.
   *
   * See `tests/helpers/axe.ts` for the stub that fixed it.
   */
  it("catches a page whose only heading is not an h1", async () => {
    expect(
      await ids(`<main><h3>Household not found</h3><p>Try again</p></main>`),
    ).toContain("page-has-heading-one");
  });

  it("catches a page with no main landmark", async () => {
    expect(await ids(`<div><h1>Event</h1><p>Loose text</p></div>`)).toContain(
      "landmark-one-main",
    );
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
