import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import HostLayout from "@/app/host/layout";
import InvitePage from "@/app/invite/[token]/page";
import { auditMarkup, describeViolations } from "../helpers/axe";
import {
  createUser,
  createFamily,
  createEvent,
  createInvitation,
} from "../helpers/factories";

/**
 * The host's navigation (KAN-37).
 *
 * Before it, `/host/events`, `/host/families` and the dashboard all existed,
 * all worked, and were linked to from nowhere — a host had to type URLs. So
 * the assertions here are about reachability and about the two boundaries that
 * matter: nothing for a signed-out visitor, and nothing at all on the guest's
 * page.
 *
 * The session is real, as everywhere else in this suite: a `sessions` row the
 * factory inserted, looked up in the database on each render. Only
 * `next/headers` is stubbed, because Next's request-scoped cookie jar exists
 * nowhere outside a server request.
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

/**
 * The layout alone, with a stand-in for the page beneath it. The page's own
 * markup is irrelevant here and would only make the assertions ambiguous —
 * "contains a link to /host/families" means nothing if the page under test is
 * the households list.
 */
async function renderNav(session: string | null): Promise<string> {
  jar.token = session;
  return renderToStaticMarkup(await HostLayout({ children: null }));
}

describe("the host navigation", () => {
  it("reaches events, households and sign-out without typing a URL", async () => {
    const host = await createUser();
    const html = await renderNav(host.token);

    expect(html).toContain('href="/host/events"');
    expect(html).toContain('href="/host/families"');
    expect(html).toContain("Your events");
    expect(html).toContain("Your households");

    /*
      Sign out ends a session, so it is a POST form and not a link. A link
      would be followed by every prefetcher and crawler that saw it, which
      means a host would be signed out by their own browser guessing at what
      they might click next.
    */
    expect(html).toContain('action="/api/v1/auth/signout"');
    expect(html).toContain('method="post"');
    expect(html).toContain("Sign out");
    expect(html).not.toContain('href="/api/v1/auth/signout"');
  });

  it("is a landmark a screen-reader user can jump to", async () => {
    const host = await createUser();
    const html = await renderNav(host.token);

    expect(html).toMatch(/<nav[^>]*aria-label="Host"/);
  });

  it("shows nothing at all to a signed-out visitor", async () => {
    const html = await renderNav(null);

    expect(html).not.toContain("/host/events");
    expect(html).not.toContain("/host/families");
    expect(html).not.toContain("Sign out");
    expect(html).not.toContain("<nav");
  });

  it("shows nothing for a session that is no longer good", async () => {
    // A revoked or expired cookie is a signed-out visitor, not a host whose
    // bar happens to lead to redirects.
    const html = await renderNav("not-a-session-token");

    expect(html).not.toContain("<nav");
  });

  it("does not print the host's email address", async () => {
    // The same argument `/verify` makes, with more force: this bar is on every
    // host page, so an address here is an address in every screenshot.
    const host = await createUser({ email: "host-nav@example.test" });
    const html = await renderNav(host.token);

    expect(html).not.toContain("host-nav@example.test");
  });

  it("styles itself from the design tokens, not from literal colours", async () => {
    const host = await createUser();
    const html = await renderNav(host.token);

    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(html).not.toMatch(/\brgba?\(/);
  });

  it("meets WCAG 2.2 AA (automated)", async () => {
    const host = await createUser();
    /*
      A bare bar is not a document, and axe's document-level rules (a `main`
      landmark, a heading, a page title) would all fire on the fragment rather
      than on anything real. Those are covered on the pages themselves in
      `a11y-audit`, which renders whole ones.
    */
    const violations = await auditMarkup(await renderNav(host.token), {
      skip: {
        "landmark-one-main": "a layout fragment is not a whole document",
        "page-has-heading-one": "a layout fragment is not a whole document",
        region: "the page beneath supplies the main landmark",
      },
    });
    expect(
      violations.length,
      violations.length === 0 ? "" : describeViolations(violations),
    ).toBe(0);
  });
});

/**
 * KAN-16 shipped the gate without the signpost: publishing an event and
 * sending invitations both require a confirmed address, and nothing anywhere
 * pointed an unverified host at `/verify`. They found out by being refused,
 * having already written the event.
 */
describe("the unverified-account banner", () => {
  it("points an unverified host at /verify", async () => {
    const host = await createUser({ verified: false });
    const html = await renderNav(host.token);

    expect(html).toContain('href="/verify"');
    expect(html).toContain("not confirmed");
    // It says what is actually blocked, so the host knows why they care.
    expect(html).toMatch(/publish an event or\s+send invitations/);
  });

  it("stays out of the way of a confirmed one", async () => {
    const host = await createUser();
    const html = await renderNav(host.token);

    expect(html).not.toContain('href="/verify"');
    expect(html).not.toContain("not confirmed");
  });

  it("does not interrupt: it is a status, not an alert", async () => {
    const host = await createUser({ verified: false });
    const html = await renderNav(host.token);

    /*
      A standing condition the host arrived into, announced once when the
      region is read — not an assertive live region shouting over every page
      load for as long as the address stays unconfirmed.
    */
    expect(html).toContain('role="status"');
    expect(html).not.toContain('role="alert"');
  });
});

/**
 * The boundary that matters most, and the reason the bar is hung off a layout
 * under `/host` rather than imported by each page: a guest has no account, and
 * host chrome on the one page a forwarded link reaches would tell whoever
 * received it that there is a console to go looking for.
 */
describe("the guest's invitation page", () => {
  it("carries no host navigation", async () => {
    const hostUser = await createUser();
    const guest = await createUser();
    const event = await createEvent(hostUser.id, {
      title: "Diwali at the Patels",
    });
    const family = await createFamily(guest.id, { name: "The Patels" });
    const { responseToken } = await createInvitation(event.id, family.id);

    const html = renderToStaticMarkup(
      await InvitePage({
        params: Promise.resolve({ token: responseToken }),
        searchParams: Promise.resolve({}),
      }),
    );

    expect(html).toContain("Diwali at the Patels");
    expect(html).not.toContain("/host/");
    expect(html).not.toContain("Sign out");
    expect(html).not.toContain("signout");
    expect(html).not.toContain('aria-label="Host"');
    expect(html).not.toContain("/verify");
  });
});
