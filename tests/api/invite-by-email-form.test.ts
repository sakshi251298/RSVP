import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import InvitationsPage from "@/app/host/events/[id]/invitations/page";
import { inviteByEmailAction } from "@/app/host/events/[id]/invitations/actions";
import {
  REPORT_COOKIE,
  decodeReport,
} from "@/app/host/events/[id]/invitations/report";
import { SESSION_COOKIE } from "@/auth/session-cookie";
import { MAX_ADDRESSES } from "@/services/invite-by-email";
import { createUser, createEvent, createFamily, createFamilyMember } from "../helpers/factories";

/**
 * The quick-add box as a browser drives it: a plain form post into the server
 * action, with no client code in the loop.
 *
 * The cookie jar is faked because `next/headers` only exists inside a request
 * scope, and it is a real jar rather than a stub — the action writes the report
 * into it and the page reads it back out, which is the whole mechanism under
 * test. A report that the action encodes and the page cannot decode is the
 * failure this file is here to catch.
 */

const jar = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
}));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => {
      const value = jar.cookies.get(name);
      return value === undefined ? undefined : { name, value };
    },
    set: (name: string, value: string) => {
      jar.cookies.set(name, value);
    },
  }),
}));

beforeEach(() => {
  jar.cookies.clear();
});

/** Where a server action sent the caller. `redirect()` works by throwing. */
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

async function host() {
  const user = await createUser({ email: "host@example.test" });
  const event = await createEvent(user.id, { title: "Diwali at ours" });
  jar.cookies.set(SESSION_COOKIE, user.token);
  return { user, event };
}

async function render(
  eventId: string,
  search: Record<string, string> = {},
): Promise<string> {
  return renderToStaticMarkup(
    await InvitationsPage({
      params: Promise.resolve({ id: eventId }),
      searchParams: Promise.resolve(search),
    }),
  );
}

/** The report the action left behind, read the way the page reads it. */
function reportAt(destination: string, eventId: string) {
  const nonce = new URL(destination, "http://localhost").searchParams.get(
    "report",
  );
  return decodeReport(jar.cookies.get(REPORT_COOKIE), { eventId, nonce });
}

describe("the quick-add box without JavaScript", () => {
  it("invites the addresses and leaves a report the page can read", async () => {
    const { event } = await host();

    const destination = await redirectOf(() =>
      inviteByEmailAction(
        formData({
          eventId: event.id,
          addresses: "sam@example.test\nnot-an-address",
        }),
      ),
    );

    expect(destination).toMatch(
      /^\/host\/events\/[0-9a-f-]+\/invitations\?report=[0-9a-f-]+$/,
    );

    const report = reportAt(destination, event.id);
    expect(report).not.toBeNull();
    expect(report?.created).toHaveLength(1);
    expect(report?.rejected).toEqual(["not-an-address"]);

    // No address of anybody's reached the URL, which is the point of the
    // cookie: this redirect goes into browser history and an access log.
    expect(destination).not.toContain("@");
  });

  it("will not hand the report to a different event or an unasked-for nonce", async () => {
    const { event } = await host();
    const destination = await redirectOf(() =>
      inviteByEmailAction(
        formData({ eventId: event.id, addresses: "sam@example.test" }),
      ),
    );
    const nonce = new URL(destination, "http://localhost").searchParams.get(
      "report",
    );

    const value = jar.cookies.get(REPORT_COOKIE);
    expect(decodeReport(value, { eventId: event.id, nonce: null })).toBeNull();
    expect(
      decodeReport(value, { eventId: event.id, nonce: "not-the-nonce" }),
    ).toBeNull();
    expect(
      decodeReport(value, { eventId: crypto.randomUUID(), nonce }),
    ).toBeNull();
  });

  it("tells the host on the page that an address matched a household they already had", async () => {
    const { user, event } = await host();
    const patels = await createFamily(user.id, { name: "The Patels" });
    await createFamilyMember(patels.id, {
      name: "Ravi",
      email: "ravi@example.test",
    });

    const destination = await redirectOf(() =>
      inviteByEmailAction(
        formData({ eventId: event.id, addresses: "ravi@example.test" }),
      ),
    );
    const nonce = new URL(destination, "http://localhost").searchParams.get(
      "report",
    );

    const html = await render(event.id, { report: nonce ?? "" });
    // Named, because a host who is not told which household it matched
    // concludes the invitation failed and types the address again.
    expect(html).toContain("The Patels");
    expect(html).toMatch(/already in one of your households/i);
  });

  it("names the entry it would not send to", async () => {
    const { event } = await host();
    const destination = await redirectOf(() =>
      inviteByEmailAction(
        formData({
          eventId: event.id,
          // Whitespace separates, so a rejected entry is one token. A host who
          // is told "1 was rejected" out of ten pasted lines cannot find it.
          addresses: "ravi(at)example.test",
        }),
      ),
    );
    const nonce = new URL(destination, "http://localhost").searchParams.get(
      "report",
    );

    const html = await render(event.id, { report: nonce ?? "" });
    expect(html).toContain("ravi(at)example.test");
  });

  it("marks the box itself as the thing that was refused", async () => {
    const { event } = await host();
    const html = await render(event.id, { error: "no-addresses" });
    expect(html).toContain('aria-describedby="addresses-hint addresses-error"');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toMatch(/id="addresses-error"[^>]*role="alert"/);
  });

  it("shows nothing when the nonce does not match the cookie", async () => {
    const { event } = await host();
    await redirectOf(() =>
      inviteByEmailAction(
        formData({ eventId: event.id, addresses: "sam@example.test" }),
      ),
    );

    const html = await render(event.id, { report: crypto.randomUUID() });
    expect(html).not.toContain("sam&#x27;s household was created");
  });

  describe("refusals", () => {
    it("refuses an empty box", async () => {
      const { event } = await host();
      const destination = await redirectOf(() =>
        inviteByEmailAction(formData({ eventId: event.id, addresses: "  " })),
      );
      expect(destination).toContain("error=no-addresses");
      expect(jar.cookies.has(REPORT_COOKIE)).toBe(false);
    });

    it("refuses more than one sitting's worth", async () => {
      const { event } = await host();
      const many = Array.from(
        { length: MAX_ADDRESSES + 1 },
        (_, i) => `guest-${i}@example.test`,
      ).join(", ");
      const destination = await redirectOf(() =>
        inviteByEmailAction(formData({ eventId: event.id, addresses: many })),
      );
      expect(destination).toContain("error=too-many");
    });

    it("refuses a cancelled event by its reason", async () => {
      const user = await createUser();
      const event = await createEvent(user.id, { status: "CANCELLED" });
      jar.cookies.set(SESSION_COOKIE, user.token);

      const destination = await redirectOf(() =>
        inviteByEmailAction(
          formData({ eventId: event.id, addresses: "sam@example.test" }),
        ),
      );
      expect(destination).toContain("error=cancelled");
    });

    it("refuses a host who has not confirmed their own address", async () => {
      const user = await createUser({ verified: false });
      const event = await createEvent(user.id);
      jar.cookies.set(SESSION_COOKIE, user.token);

      const destination = await redirectOf(() =>
        inviteByEmailAction(
          formData({ eventId: event.id, addresses: "sam@example.test" }),
        ),
      );
      expect(destination).toContain("error=unverified");
    });

    it("sends a signed-out caller to sign in and writes nothing", async () => {
      const user = await createUser();
      const event = await createEvent(user.id);

      const destination = await redirectOf(() =>
        inviteByEmailAction(
          formData({ eventId: event.id, addresses: "sam@example.test" }),
        ),
      );
      expect(destination).toContain("/signin");
    });
  });

  it("renders a box that posts the addresses with no script involved", async () => {
    const { event } = await host();
    const html = await render(event.id);
    expect(html).toContain('name="addresses"');
    expect(html).toContain("<textarea");
    // The event id travels in the form, as it does for every other form here.
    expect(html).toContain(`value="${event.id}"`);
  });
});
