import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import AccountsPage from "@/app/admin/accounts/page";
import { createUser } from "../helpers/factories";

/**
 * The account directory screen.
 *
 * A server component, so it renders to markup and can be read without a
 * browser. The session is real — a `sessions` row the factory inserted, looked
 * up in the database on every render — and only `next/headers` is stubbed,
 * because Next's request-scoped cookie jar exists nowhere outside a request.
 *
 * These assertions are about **what each role is shown**, which is the
 * cosmetic half of this ticket. The enforcement half is asserted at the HTTP
 * boundary in `tests/api/roles.test.ts`, and that is the half that matters: if
 * every one of these tests were deleted, no account would gain access to
 * anything. The page hides controls because showing a person a button that
 * will refuse them is bad manners, not because hiding it is a security
 * control.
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

async function render(token: string | null): Promise<string> {
  jar.token = token;
  return renderToStaticMarkup(
    await AccountsPage({ searchParams: Promise.resolve({}) }),
  );
}

describe("the account directory page", () => {
  it("shows an ADMIN every account and a control to change each role", async () => {
    const admin = await createUser({ role: "ADMIN", email: "boss@example.test" });
    await createUser({ role: "USER", email: "member@example.test" });

    const html = await render(admin.token);

    expect(html).toContain("boss@example.test");
    expect(html).toContain("member@example.test");
    // A plain form with a submit button, so it works with no JavaScript.
    expect(html).toContain("<form");
    expect(html).toContain("<select");
    expect(html.toLowerCase()).toContain("</button>");
  });

  /**
   * A MANAGER may read the directory and may not write to it, so the control
   * is not drawn. The map is what decides — not a second opinion in the page.
   */
  it("shows a MANAGER the directory with no role control at all", async () => {
    const manager = await createUser({
      role: "MANAGER",
      email: "manager@example.test",
    });
    await createUser({ role: "USER", email: "member@example.test" });

    const html = await render(manager.token);

    expect(html).toContain("member@example.test");
    expect(html).not.toContain("<select");
    expect(html).not.toContain("<form");
  });

  it("offers an ADMIN no control to change their own role", async () => {
    const admin = await createUser({ role: "ADMIN", email: "boss@example.test" });
    await createUser({ role: "USER", email: "member@example.test" });

    const html = await render(admin.token);

    // One row carries a form (the other account); the admin's own does not.
    expect(html.match(/<form/g) ?? []).toHaveLength(1);
    expect(html).toContain("cannot change your own role");
  });

  it("refuses a USER, and shows them nobody's email address", async () => {
    const user = await createUser({ role: "USER", email: "ordinary@example.test" });
    await createUser({ role: "ADMIN", email: "boss@example.test" });

    const html = await render(user.token);

    expect(html).not.toContain("boss@example.test");
    expect(html).not.toContain("<select");
    expect(html.toLowerCase()).toContain("not available");
  });

  it("reveals no household or guest data to anybody", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const html = await render(admin.token);

    expect(html).not.toContain("household");
    expect(html).not.toContain("Household");
  });
});

/**
 * A signed-out visitor is sent to sign in, exactly as the host screens do.
 * `redirect()` throws a Next control-flow error, which is what is asserted —
 * the page must not render, and must not decide the visitor is merely
 * unauthorized-and-shown-a-refusal.
 */
describe("the account directory and a signed-out visitor", () => {
  it("redirects to sign-in", async () => {
    await expect(render(null)).rejects.toThrow();
  });

  it("redirects a dead session token to sign-in too", async () => {
    await expect(render("not-a-live-token")).rejects.toThrow();
  });
});

/*
 * The WCAG 2.2 AA audit for this page used to live here, and it was audited
 * properly — in every state a viewer can land in, refusals included. It was
 * also not part of the thing CI calls "the accessibility check", which runs
 * `tests/unit/a11y-audit.test.ts` by name. KAN-38 moved it there, along with
 * the audits that were sitting in two other files for the same good reason.
 * One audit nobody has to remember to run beats four.
 *
 * It is covered more thoroughly there than it was here: the four refusals a
 * role change can produce, and the notice after one succeeds, are states this
 * page can be in and were not being audited in any file.
 */
