import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import InvitationsPage from "@/app/host/events/[id]/invitations/page";
import {
  inviteFamiliesAction,
  revokeInvitationAction,
} from "@/app/host/events/[id]/invitations/actions";
import { getEvent } from "@/services/events";
import { listInvitations } from "@/services/invitations";
import { outbox } from "../setup";
import { auditMarkup, describeViolations } from "../helpers/axe";
import {
  createUser,
  createFamily,
  createFamilyMember,
  createEvent,
} from "../helpers/factories";

/**
 * The host's invitation screen (KAN-27). A server component, so it renders to
 * markup and can be read without a browser.
 *
 * The assertions are about what the host can read and what the forms do — who
 * was emailed, who has no address, which link is which, where a form posts —
 * not about markup structure, so a restyle must not break them.
 *
 * The session is real: a `sessions` row the factory inserted, looked up in the
 * database on every render. Only `next/headers` is stubbed, because Next's
 * request-scoped cookie jar exists nowhere outside a server request.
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

type Search = Record<string, string | string[] | undefined>;

async function render(
  eventId: string,
  session: { token?: string } | Record<string, never>,
  search: Search = {},
): Promise<string> {
  jar.token = "token" in session ? (session.token ?? null) : null;
  return renderToStaticMarkup(
    await InvitationsPage({
      params: Promise.resolve({ id: eventId }),
      searchParams: Promise.resolve(search),
    }),
  );
}

/**
 * Where an action sent the host, or a throw if it returned without
 * redirecting.
 *
 * `redirect()` works by throwing, and Next encodes the destination into the
 * thrown error's `digest` as `NEXT_REDIRECT;<kind>;<url>;<status>;`. Reading it
 * is the only way to observe a redirect outside a real request, and it is what
 * Next's own tests do.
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

function form(fields: Record<string, string | string[]>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    for (const one of Array.isArray(value) ? value : [value]) {
      data.append(key, one);
    }
  }
  return data;
}

/** Runs an action as the holder of this session token. */
async function as<T>(token: string | null, run: () => Promise<T>): Promise<T> {
  jar.token = token;
  return run();
}

describe("the invitation screen", () => {
  it("offers the host's own households to invite", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { title: "Diwali at ours" });
    await createFamily(host.id, { name: "The Patels" });
    await createFamily(host.id, { name: "The Okonkwos" });

    const html = await render(event.id, { token: host.token });

    expect(html).toContain("Diwali at ours");
    expect(html).toContain("The Patels");
    expect(html).toContain("The Okonkwos");
    // Checkboxes, so one submission can invite several households without
    // JavaScript having arrived.
    expect(html).toContain('name="familyId"');
    expect(html).toContain('type="checkbox"');
  });

  it("reports who was emailed, who has no address, and where the response link went", async () => {
    // The owner is the host, and they listed themselves among the members, so
    // the fan-out addresses them with the credential that answers.
    const host = await createUser({ email: "asha@example.test" });
    const event = await createEvent(host.id, { title: "Diwali at ours" });
    const patels = await createFamily(host.id, { name: "The Patels" });
    await createFamilyMember(patels.id, {
      name: "Asha",
      email: "asha@example.test",
    });
    await createFamilyMember(patels.id, { name: "Ravi", email: "ravi@example.test" });
    // No address. Not an error — a gap the host can close, and can only close
    // if they are told about it.
    await createFamilyMember(patels.id, { name: "Dev", email: null });

    jar.token = host.token;
    await redirectOf(() =>
      inviteFamiliesAction(form({ eventId: event.id, familyId: patels.id })),
    );

    // The independent source of truth: what the transport was actually handed.
    expect(outbox.sent.map((m) => m.to).sort()).toEqual([
      "asha@example.test",
      "ravi@example.test",
    ]);

    const html = await render(event.id, { token: host.token });

    // Everybody who was reached, by name.
    expect(html).toContain("Asha");
    expect(html).toContain("Ravi");
    // The gap, by name and called what it is.
    expect(html).toContain("Dev");
    expect(html).toContain("No email address");
    // And the address that received the link that answers.
    expect(html).toContain("asha@example.test");
  });

  it("names the owner's own address as the response-link recipient when they are not a member", async () => {
    // A household is a list of relatives, not of accounts: the owner commonly
    // lists none of their own addresses. They still hold the response link.
    const host = await createUser({ email: "host@example.test" });
    const event = await createEvent(host.id);
    const patels = await createFamily(host.id, { name: "The Patels" });
    await createFamilyMember(patels.id, { name: "Ravi", email: "ravi@example.test" });

    jar.token = host.token;
    await redirectOf(() =>
      inviteFamiliesAction(form({ eventId: event.id, familyId: patels.id })),
    );

    const ownerMessages = outbox.to("host@example.test");
    expect(ownerMessages).toHaveLength(1);

    const html = await render(event.id, { token: host.token });
    expect(html).toContain("host@example.test");
  });

  it("does not offer another host's households", async () => {
    const host = await createUser();
    const stranger = await createUser();
    const event = await createEvent(host.id);
    await createFamily(stranger.id, { name: "The Strangers" });

    const html = await render(event.id, { token: host.token });

    expect(html).not.toContain("The Strangers");
  });

  it("is a 404 on an event the caller does not host", async () => {
    const host = await createUser();
    const stranger = await createUser();
    const event = await createEvent(stranger.id, { title: "Not yours" });

    await expect(render(event.id, { token: host.token })).rejects.toThrow();
  });

  it("sends a signed-out visitor to sign in", async () => {
    const host = await createUser();
    const event = await createEvent(host.id);

    const to = await redirectOf(() => render(event.id, {}));
    expect(to).toContain("/signin");
    expect(to).toContain(encodeURIComponent(`/host/events/${event.id}/invitations`));
  });
});

/**
 * The distinction this ticket turns on. Both links are a path under `/invite/`
 * and both are a wall of base64, so nothing may rely on the host telling them
 * apart by looking: each has to say, in words, what it does and who it is for.
 */
describe("the two link kinds", () => {
  async function invited() {
    const host = await createUser({ email: "host@example.test" });
    const event = await createEvent(host.id);
    const patels = await createFamily(host.id, { name: "The Patels" });
    await createFamilyMember(patels.id, { name: "Ravi", email: "ravi@example.test" });

    jar.token = host.token;
    await redirectOf(() =>
      inviteFamiliesAction(form({ eventId: event.id, familyId: patels.id })),
    );
    return { host, event, patels };
  }

  it("labels them differently and says who each is for", async () => {
    const { host, event } = await invited();
    const html = await render(event.id, { token: host.token });

    expect(html).toContain("Household view link");
    expect(html).toContain("Response link");
    // The view link's limit, stated.
    expect(html).toContain("cannot answer");
    // The response link's danger, stated.
    expect(html).toContain("overwrite the household");

    // The copy buttons are not interchangeable either: a host copying by voice
    // or through a screen reader has to be able to name the one they want.
    expect(html).toContain("Copy view link");
    expect(html).toContain("Copy response link");
    expect(html).toContain("Copy view link for The Patels");
    expect(html).toContain("Copy response link for The Patels");
  });

  it("issues two genuinely different tokens", async () => {
    const { host, event, patels } = await invited();

    const guests = await listInvitations(event.id, host.id);
    if (!guests.ok) throw new Error("expected the guest list");
    const [invitation] = guests.value;

    expect(invitation.familyId).toBe(patels.id);
    expect(invitation.invitationToken).toBeTruthy();
    expect(invitation.responseToken).toBeTruthy();
    // If these were ever the same value, every member who could view could
    // also answer, and the labels above would be a lie.
    expect(invitation.invitationToken).not.toBe(invitation.responseToken);

    const html = await render(event.id, { token: host.token });
    expect(html).toContain(`/invite/${invitation.invitationToken}`);
    expect(html).toContain(`/invite/${invitation.responseToken}`);
  });

  it("offers the event's general link, marked public", async () => {
    const { host, event } = await invited();
    const html = await render(event.id, { token: host.token });

    const view = await getEvent(event.id, host.id);
    if (!view.ok) throw new Error("expected the event");

    expect(html).toContain("General event link");
    expect(html).toContain("public");
    expect(html).toContain(`/invite/${view.value.generalLinkToken}`);
  });
});

describe("revoking an invitation", () => {
  async function invited() {
    const host = await createUser({ email: "host@example.test" });
    const event = await createEvent(host.id);
    const patels = await createFamily(host.id, { name: "The Patels" });
    await createFamilyMember(patels.id, { name: "Ravi", email: "ravi@example.test" });

    jar.token = host.token;
    await redirectOf(() =>
      inviteFamiliesAction(form({ eventId: event.id, familyId: patels.id })),
    );

    const guests = await listInvitations(event.id, host.id);
    if (!guests.ok) throw new Error("expected the guest list");
    return { host, event, patels, invitation: guests.value[0] };
  }

  it("asks first, and says what revoking does to the guest", async () => {
    const { host, event, invitation } = await invited();

    const html = await render(event.id, { token: host.token }, {
      revoke: invitation.id,
    });

    expect(html).toContain("Revoke The Patels’s invitation?");
    // The consequence, from the side it lands on.
    expect(html).toContain("stop working");
    expect(html).toContain("Yes, revoke it");
    // And a way out that changes nothing.
    expect(html).toContain("Keep the invitation");
  });

  it("does not revoke merely by asking to see the confirmation", async () => {
    const { host, event, invitation } = await invited();

    await render(event.id, { token: host.token }, { revoke: invitation.id });

    const guests = await listInvitations(event.id, host.id);
    if (!guests.ok) throw new Error("expected the guest list");
    expect(guests.value[0].revokedAt).toBeNull();
  });

  it("revokes once confirmed, and keeps the household visibly revoked", async () => {
    const { host, event, invitation } = await invited();

    const to = await as(host.token, () =>
      redirectOf(() =>
        revokeInvitationAction(
          form({ eventId: event.id, invitationId: invitation.id }),
        ),
      ),
    );
    expect(to).toContain("revoked=1");

    const guests = await listInvitations(event.id, host.id);
    if (!guests.ok) throw new Error("expected the guest list");
    expect(guests.value[0].revokedAt).not.toBeNull();

    const html = await render(event.id, { token: host.token });
    // Still listed — a household that vanished would take the record of its
    // invitation with it.
    expect(html).toContain("The Patels");
    expect(html).toContain("Revoked");
    // And its links are gone from the page, because they no longer work.
    expect(html).not.toContain(`/invite/${invitation.invitationToken}`);
    expect(html).not.toContain(`/invite/${invitation.responseToken}`);
    // The way back is offered.
    expect(html).toContain("Invite again");
  });

  it("refuses to revoke another host's invitation", async () => {
    const { event, invitation } = await invited();
    const stranger = await createUser();

    const to = await as(stranger.token, () =>
      redirectOf(() =>
        revokeInvitationAction(
          form({ eventId: event.id, invitationId: invitation.id }),
        ),
      ),
    );
    expect(to).toContain("error=missing");
    expect(to).not.toContain("revoked=1");
  });
});

/**
 * The WCAG 2.2 AA audit for this screen, in the shape KAN-22 set: every state
 * of a page is a different document, so every state is audited separately. A
 * page that is clean while empty and broken once the confirmation appears is a
 * broken page — the confirmation is the state the host is in when a mistake
 * costs a household its links.
 *
 * What the audit can and cannot see is documented on `helpers/axe`: markup
 * yes, colour and focus no.
 */
describe("accessibility", () => {
  async function clean(name: string, html: string): Promise<void> {
    const violations = await auditMarkup(html);
    expect(
      violations.length,
      violations.length === 0
        ? ""
        : `${name} has ${violations.length} WCAG 2.2 AA violation(s):\n${describeViolations(violations)}`,
    ).toBe(0);
  }

  it("is clean with nobody invited yet", async () => {
    const host = await createUser();
    const event = await createEvent(host.id);
    await createFamily(host.id, { name: "The Patels" });

    await clean("the empty guest list", await render(event.id, { token: host.token }));
  });

  it("is clean with a household invited, a gap, and both links shown", async () => {
    const host = await createUser({ email: "host@example.test" });
    const event = await createEvent(host.id);
    const patels = await createFamily(host.id, { name: "The Patels" });
    await createFamilyMember(patels.id, { name: "Ravi", email: "ravi@example.test" });
    await createFamilyMember(patels.id, { name: "Dev", email: null });

    jar.token = host.token;
    await redirectOf(() =>
      inviteFamiliesAction(form({ eventId: event.id, familyId: patels.id })),
    );

    await clean("the guest list", await render(event.id, { token: host.token }));
  });

  it("is clean while confirming a revoke, and once revoked", async () => {
    const host = await createUser({ email: "host@example.test" });
    const event = await createEvent(host.id);
    const patels = await createFamily(host.id, { name: "The Patels" });
    await createFamilyMember(patels.id, { name: "Ravi", email: "ravi@example.test" });

    jar.token = host.token;
    await redirectOf(() =>
      inviteFamiliesAction(form({ eventId: event.id, familyId: patels.id })),
    );
    const guests = await listInvitations(event.id, host.id);
    if (!guests.ok) throw new Error("expected the guest list");
    const invitation = guests.value[0];

    await clean(
      "the revoke confirmation",
      await render(event.id, { token: host.token }, { revoke: invitation.id }),
    );

    await as(host.token, () =>
      redirectOf(() =>
        revokeInvitationAction(
          form({ eventId: event.id, invitationId: invitation.id }),
        ),
      ),
    );

    await clean(
      "a revoked household",
      await render(event.id, { token: host.token }, { revoked: "1" }),
    );
  });

  it("is clean on a refusal", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { status: "CANCELLED" });
    await createFamily(host.id, { name: "The Patels" });

    await clean(
      "the cancelled refusal",
      await render(event.id, { token: host.token }, { error: "cancelled" }),
    );
  });
});

describe("inviting to a cancelled event", () => {
  it("is refused with the reason, and sends nothing", async () => {
    const host = await createUser();
    const event = await createEvent(host.id, { status: "CANCELLED" });
    const patels = await createFamily(host.id, { name: "The Patels" });
    await createFamilyMember(patels.id, { name: "Ravi", email: "ravi@example.test" });

    const to = await as(host.token, () =>
      redirectOf(() =>
        inviteFamiliesAction(form({ eventId: event.id, familyId: patels.id })),
      ),
    );

    expect(to).toContain("error=cancelled");
    expect(outbox.sent).toHaveLength(0);

    // And the page says why, rather than that something went wrong.
    const html = await render(event.id, { token: host.token }, {
      error: "cancelled",
    });
    expect(html).toContain("cancelled");
    expect(html).toContain("Nothing was sent");
  });
});

describe("re-sending an invitation", () => {
  it("sends again without issuing new links or a second guest-list entry", async () => {
    const host = await createUser({ email: "host@example.test" });
    const event = await createEvent(host.id);
    const patels = await createFamily(host.id, { name: "The Patels" });
    await createFamilyMember(patels.id, { name: "Ravi", email: "ravi@example.test" });

    await as(host.token, () =>
      redirectOf(() =>
        inviteFamiliesAction(form({ eventId: event.id, familyId: patels.id })),
      ),
    );
    const first = await listInvitations(event.id, host.id);
    if (!first.ok) throw new Error("expected the guest list");
    const sentFirst = outbox.sent.length;

    await as(host.token, () =>
      redirectOf(() =>
        inviteFamiliesAction(form({ eventId: event.id, familyId: patels.id })),
      ),
    );
    const second = await listInvitations(event.id, host.id);
    if (!second.ok) throw new Error("expected the guest list");

    // One household, one entry.
    expect(second.value).toHaveLength(1);
    // The link already in Ravi's inbox still works: it is the same token.
    expect(second.value[0].invitationToken).toBe(first.value[0].invitationToken);
    expect(second.value[0].responseToken).toBe(first.value[0].responseToken);
    // But the mail went again, which is what the host asked for.
    expect(outbox.sent.length).toBeGreaterThan(sentFirst);
  });

  it("invites several households in one submission", async () => {
    const host = await createUser();
    const event = await createEvent(host.id);
    const patels = await createFamily(host.id, { name: "The Patels" });
    const okonkwos = await createFamily(host.id, { name: "The Okonkwos" });

    const to = await as(host.token, () =>
      redirectOf(() =>
        inviteFamiliesAction(
          form({ eventId: event.id, familyId: [patels.id, okonkwos.id] }),
        ),
      ),
    );
    expect(to).toContain("sent=2");

    const guests = await listInvitations(event.id, host.id);
    if (!guests.ok) throw new Error("expected the guest list");
    expect(guests.value.map((i) => i.familyName).sort()).toEqual([
      "The Okonkwos",
      "The Patels",
    ]);
  });

  it("refuses an empty choice rather than claiming it sent something", async () => {
    const host = await createUser();
    const event = await createEvent(host.id);

    const to = await as(host.token, () =>
      redirectOf(() => inviteFamiliesAction(form({ eventId: event.id }))),
    );

    expect(to).toContain("error=none-chosen");
    expect(outbox.sent).toHaveLength(0);
  });

  it("will not invite a household belonging to someone else", async () => {
    const host = await createUser();
    const stranger = await createUser();
    const event = await createEvent(host.id);
    const theirs = await createFamily(stranger.id, { name: "The Strangers" });

    const to = await as(host.token, () =>
      redirectOf(() =>
        inviteFamiliesAction(form({ eventId: event.id, familyId: theirs.id })),
      ),
    );

    expect(to).toContain("error=missing");
    expect(outbox.sent).toHaveLength(0);
  });
});
