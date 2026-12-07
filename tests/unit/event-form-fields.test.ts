import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import NewEventPage from "@/app/host/events/new/page";
import { createUser } from "../helpers/factories";

/**
 * The event form's field furniture, and two accessibility defects found in it
 * during this wave.
 *
 * Neither belongs to KAN-24's own feature, but both live in
 * `app/host/events/fields.tsx`, which KAN-24 is editing anyway:
 *
 *   1. The focus ring was `ring-ring/40`. KAN-22 had already taken the alpha
 *      off the same ring in `ui/input.tsx` and `ui/select.tsx` because at 40%
 *      it measures about 1.5:1 against the ~3:1 SC 1.4.11 asks of a
 *      non-text indicator; the copy in this file was missed.
 *   2. A refusal rendered a bare `role="alert"`. It was announced, but the
 *      box it was about was never marked — so a screen-reader user heard that
 *      something was wrong without learning which of eight fields it was.
 *      SC 3.3.1 wants the error identified, and `aria-describedby` plus
 *      `aria-invalid` on the field is how. `fieldAria` in the guest form
 *      (`invite/[token]/rsvp-form.tsx`) already did both; this follows it.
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

async function renderNew(error?: string): Promise<string> {
  jar.token = (await createUser()).token;
  return renderToStaticMarkup(
    await NewEventPage({
      searchParams: Promise.resolve(error === undefined ? {} : { error }),
    }),
  );
}

/** The element carrying a given attribute value, as a readable tag string. */
function tagWith(html: string, needle: string): string {
  const at = html.indexOf(needle);
  if (at === -1) return "";
  const start = html.lastIndexOf("<", at);
  const end = html.indexOf(">", at);
  return html.slice(start, end + 1);
}

describe("the focus ring on the event form's own controls", () => {
  /**
   * Asserted as the absence of the diluted class rather than the presence of
   * the solid one, because that is the defect: a ring at 40% alpha is a focus
   * indicator a sighted keyboard user can lose.
   */
  it("is the full-strength ring, not a 40% one", async () => {
    const html = await renderNew();

    expect(html).toContain("focus-visible:ring-ring");
    expect(html).not.toContain("ring-ring/40");
  });
});

describe("a refused field", () => {
  it("marks the box the refusal is about", async () => {
    const html = await renderNew("title");
    const input = tagWith(html, 'id="title"');

    expect(input).toContain('aria-invalid="true"');
    expect(input).toContain("title-error");
  });

  it("points the box at the words, without losing its hint", async () => {
    const html = await renderNew("title");
    const input = tagWith(html, 'id="title"');

    // The hint and the refusal, in that order: what the field is for, then
    // what is wrong with it.
    expect(input).toContain('aria-describedby="title-hint title-error"');
    expect(html).toContain('id="title-error"');
  });

  it("marks a select the same way as an input", async () => {
    const html = await renderNew("timezone");
    const select = tagWith(html, 'id="timezone"');

    expect(select).toContain('aria-invalid="true"');
    expect(select).toContain("timezone-error");
    expect(html).toContain('id="timezone-error"');
  });

  it("marks the description box, which is a textarea", async () => {
    const html = await renderNew("description");
    const textarea = tagWith(html, 'id="description"');

    expect(textarea).toContain('aria-invalid="true"');
    expect(textarea).toContain("description-error");
    expect(html).toContain('id="description-error"');
  });

  /**
   * A field that is not the faulty one is not marked, and says nothing.
   *
   * The assertions are on the *attribute*, not on the substring: these
   * controls carry an `aria-invalid:border-destructive` Tailwind class, so
   * `aria-invalid` appears in every one of them as part of a class name.
   */
  it("leaves every other field alone", async () => {
    const html = await renderNew("title");
    const other = tagWith(html, 'id="location"');

    expect(other).not.toContain('aria-invalid="true"');
    expect(other).not.toContain("location-error");
    expect(html).not.toContain('id="location-error"');
  });

  it("marks nothing when nothing was refused", async () => {
    const html = await renderNew();

    expect(html).not.toContain('aria-invalid="true"');
    expect(html).not.toContain('id="title-error"');
    expect(html).not.toContain("title-hint title-error");
  });
});
