import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import InvitePage from "@/app/invite/[token]/page";
import { eventAccent } from "@/app/invite/[token]/accent";
import * as presentation from "@/app/invite/[token]/presentation";
import {
  createUser,
  createFamily,
  createEvent,
  createInvitation,
} from "../helpers/factories";

/**
 * The invitation's presentation: the flyer, and the host's accent colour.
 *
 * The accent is the awkward one. `events` has no `theme_color` column yet —
 * KAN-23 adds it along with the host-facing field — so the value this page
 * reads is absent today and will be a string tomorrow, and the page has to be
 * right both ways. These tests pin the "absent" half, which is the half that
 * is live, and `accent.ts` carries the other half so it is exercised now
 * rather than discovered later.
 */

async function invited(overrides: Parameters<typeof createEvent>[1] = {}) {
  const host = await createUser();
  const guest = await createUser();
  const event = await createEvent(host.id, {
    title: "Diwali at the Patels",
    ...overrides,
  });
  const family = await createFamily(guest.id, { name: "The Patels" });
  const { token, responseToken } = await createInvitation(event.id, family.id);
  return { event, token, responseToken };
}

async function render(token: string): Promise<string> {
  const element = await InvitePage({
    params: Promise.resolve({ token }),
    searchParams: Promise.resolve({}),
  });
  return renderToStaticMarkup(element);
}

describe("the flyer", () => {
  it("is shown when the event has one, described rather than named", async () => {
    const { responseToken } = await invited({
      flyerUrl: "https://cdn.example.test/diwali.jpg",
    });
    const html = await render(responseToken);

    expect(html).toContain("https://cdn.example.test/diwali.jpg");
    /*
      The alt text used to be the bare event title, which the `h1` two lines
      below already says — a screen reader read the title twice in a row and
      the guest learned nothing about the image itself. It now says what the
      thing is. KAN-22.
    */
    expect(html).toContain(
      'alt="Flyer for Diwali at the Patels, supplied by the host"',
    );
  });

  it("leaves no empty frame behind when the event has none", async () => {
    const { responseToken } = await invited({ flyerUrl: null });
    const html = await render(responseToken);

    expect(html).not.toContain("<img");
    // And the invitation still reads as an invitation.
    expect(html).toContain("Diwali at the Patels");
  });
});

describe("the host's accent colour", () => {
  /**
   * The live case: no column, so no colour. The page must not emit a half-set
   * custom property, and must not fall over reading a field that is not there.
   */
  it("renders with the palette's own accent when the event sets none", async () => {
    const { responseToken } = await invited();
    const html = await render(responseToken);

    expect(html).toContain("Diwali at the Patels");
    expect(html).not.toContain("--primary:");
    expect(html).not.toContain("undefined");
  });

  it("reads nothing from an event row that has no theme colour field", () => {
    expect(eventAccent({})).toEqual({});
    expect(eventAccent({ themeColor: null })).toEqual({});
  });

  it("drives the accent tokens once the field carries a colour", () => {
    expect(eventAccent({ themeColor: "#1d4ed8" })).toMatchObject({
      "--primary": "#1d4ed8",
      /*
        The ring is a reference, not the colour: it has to follow the colour
        scheme and a `style` attribute cannot hold a media query. KAN-22 split
        the accent in two — the host's colour for fills, a contrast-clamped
        version of it for boundaries like this one, because a pale accent as a
        focus ring is invisible rather than merely ugly. The arithmetic is in
        `theme-contrast`.
      */
      "--ring": "var(--accent-safe)",
      "--accent-safe-light": "#1d4ed8",
    });
  });

  it("ignores a colour the host could not have produced", () => {
    expect(eventAccent({ themeColor: "red; background:url(x)" })).toEqual({});
  });

  /**
   * The wiring, which cannot be tested through a row: `events` has no
   * `theme_color` column to put a colour in. So the one thing that will change
   * when KAN-23 lands — a presentation that carries a colour — is supplied
   * here, and what the page does with it is the assertion. If this breaks, the
   * accent has been unplugged from the page and no amount of column-adding
   * will reconnect it.
   */
  it("scopes the colour to the page as accent-token overrides", async () => {
    const { responseToken } = await invited();
    const spy = vi
      .spyOn(presentation, "invitationPresentation")
      .mockResolvedValue({ flyerUrl: null, themeColor: "#1d4ed8" });

    try {
      const html = await render(responseToken);
      expect(html).toContain("--primary:#1d4ed8");
      // The derived foreground, not a supplied one: white reads on that blue.
      expect(html).toContain("--primary-foreground:#ffffff");
      /*
        And the boundary accent, which this blue is already dark enough to be
        unchanged by, plus the ring pointing at the scheme switch in
        `globals.css`. KAN-22.
      */
      expect(html).toContain("--accent-safe-light:#1d4ed8");
      expect(html).toContain("--ring:var(--accent-safe)");
    } finally {
      spy.mockRestore();
    }
  });
});
