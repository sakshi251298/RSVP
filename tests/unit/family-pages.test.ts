import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import FamiliesPage from "@/app/host/families/page";
import FamilyPage from "@/app/host/families/[id]/page";
import {
  addMemberAction,
  createFamilyAction,
  deleteFamilyAction,
  removeMemberAction,
  renameFamilyAction,
  updateMemberAction,
} from "@/app/host/families/actions";
import { POST as submitRsvp } from "@/app/api/v1/public/invitations/[token]/rsvp/route";
import { getFamily, listFamilies } from "@/services/families";
import { callJson } from "../helpers/call";
import {
  createUser,
  createFamily,
  createFamilyMember,
  createEvent,
  createInvitation,
} from "../helpers/factories";

/**
 * The household screens. Server components, so they render to markup and can
 * be read without a browser.
 *
 * The assertions are about what the host can read and what the forms do —
 * which households exist, how many people are in them, where a form posts —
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

async function renderList(
  session: { token?: string } | Record<string, never>,
  search: Search = {},
): Promise<string> {
  jar.token = "token" in session ? (session.token ?? null) : null;
  return renderToStaticMarkup(
    await FamiliesPage({ searchParams: Promise.resolve(search) }),
  );
}

/**
 * Where an action sent the host, or null if it returned without redirecting.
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

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.append(key, value);
  return data;
}

/** Runs an action as the holder of this session token. */
async function as<T>(token: string | null, run: () => Promise<T>): Promise<T> {
  jar.token = token;
  return run();
}

describe("the household list", () => {
  it("lists the signed-in user's households with how many people are in each", async () => {
    const host = await createUser();
    const patels = await createFamily(host.id, { name: "The Patels" });
    await createFamilyMember(patels.id, { name: "Asha" });
    await createFamilyMember(patels.id, { name: "Ravi" });
    await createFamily(host.id, { name: "The Okonkwos" });

    const html = await renderList({ token: host.token });

    expect(html).toContain("The Patels");
    expect(html).toContain("The Okonkwos");
    expect(html).toContain("2 members");
    // A household with nobody in it yet says so rather than showing "0".
    expect(html).toContain("No members yet");
  });

  it("does not show another user's households", async () => {
    const host = await createUser();
    const stranger = await createUser();
    await createFamily(stranger.id, { name: "The Strangers" });

    const html = await renderList({ token: host.token });

    expect(html).not.toContain("The Strangers");
  });
});

describe("creating a household", () => {
  it("offers a form on the list page", async () => {
    const host = await createUser();
    const html = await renderList({ token: host.token });

    expect(html).toContain('name="name"');
    expect(html).toContain("New household");
  });

  it("creates it for the signed-in user and opens it", async () => {
    const host = await createUser();

    const to = await redirectOf(() =>
      as(host.token, () => createFamilyAction(form({ name: "The Patels" }))),
    );

    const families = await listFamilies(host.id);
    expect(families.map((f) => f.name)).toEqual(["The Patels"]);
    expect(to).toBe(`/host/families/${families[0].id}`);
  });

  it("refuses a nameless household and says so, without creating anything", async () => {
    const host = await createUser();

    const to = await redirectOf(() =>
      as(host.token, () => createFamilyAction(form({ name: "   " }))),
    );

    expect(to).toContain("error=name");
    expect(await listFamilies(host.id)).toEqual([]);

    const html = await renderList({ token: host.token }, { error: "name" });
    expect(html.toLowerCase()).toContain("needs a name");
  });

  it("sends a signed-out visitor to sign in instead of creating anything", async () => {
    const to = await redirectOf(() =>
      as(null, () => createFamilyAction(form({ name: "The Patels" }))),
    );

    expect(to).toContain("/signin");
  });
});

async function renderFamily(
  familyId: string,
  session: { token?: string } | Record<string, never>,
  search: Search = {},
): Promise<string> {
  jar.token = "token" in session ? (session.token ?? null) : null;
  return renderToStaticMarkup(
    await FamilyPage({
      params: Promise.resolve({ id: familyId }),
      searchParams: Promise.resolve(search),
    }),
  );
}

describe("one household", () => {
  it("shows the people in it, including a member with no email address", async () => {
    const host = await createUser();
    const family = await createFamily(host.id, { name: "The Patels" });
    await createFamilyMember(family.id, {
      name: "Asha Patel",
      email: "asha@example.test",
      relationship: "Spouse",
    });
    // The case this product exists for: a child with no address of their own.
    await createFamilyMember(family.id, { name: "Mira Patel", email: null });

    const html = await renderFamily(family.id, { token: host.token });

    expect(html).toContain("The Patels");
    expect(html).toContain("Asha Patel");
    expect(html).toContain("asha@example.test");
    expect(html).toContain("Mira Patel");
    // Not an error, not a warning, not an empty cell pretending to be one.
    expect(html).toContain("No email");
    expect(html).toContain("2 members");
  });

  it("says email is optional, and why, on the add form", async () => {
    const host = await createUser();
    const family = await createFamily(host.id);

    const html = await renderFamily(family.id, { token: host.token });
    const lower = html.toLowerCase();

    expect(lower).toContain("email (optional)");
    // The reason, not just the word: a host must not conclude that a child
    // without an address cannot be added, or invent one to get past the form.
    expect(lower).toContain("still counts toward the household");
    // And the field must not be required in markup either.
    expect(/name="email"[^>]*\srequired/.test(html)).toBe(false);
  });

  it("shows which events the household has been invited to", async () => {
    const host = await createUser();
    const family = await createFamily(host.id);
    const event = await createEvent(host.id, { title: "Diwali at the Patels" });
    await createInvitation(event.id, family.id);

    const html = await renderFamily(family.id, { token: host.token });

    expect(html).toContain("Diwali at the Patels");
  });

  it("tells a host nothing about a household that is not theirs", async () => {
    const host = await createUser();
    const stranger = await createUser();
    const theirs = await createFamily(stranger.id, { name: "The Strangers" });

    const html = await renderFamily(theirs.id, { token: host.token });

    expect(html).not.toContain("The Strangers");
    expect(html.toLowerCase()).toContain("not found");
  });

  it("reads as not found for a malformed id rather than failing", async () => {
    const host = await createUser();

    const html = await renderFamily("not-a-uuid", { token: host.token });

    expect(html.toLowerCase()).toContain("not found");
  });

  it("sends a signed-out visitor to sign in, and back here afterwards", async () => {
    const host = await createUser();
    const family = await createFamily(host.id);

    const to = await redirectOf(() => renderFamily(family.id, {}));

    expect(to).toBe(
      `/signin?next=${encodeURIComponent(`/host/families/${family.id}`)}`,
    );
  });
});

describe("members", () => {
  it("adds a member with no email at all, who still counts toward the household", async () => {
    const host = await createUser();
    const family = await createFamily(host.id);

    await redirectOf(() =>
      as(host.token, () =>
        addMemberAction(
          form({
            familyId: family.id,
            name: "Mira Patel",
            email: "",
            phone: "",
            relationship: "Daughter",
          }),
        ),
      ),
    );

    const [stored] = await listFamilies(host.id);
    expect(
      stored.members.map((m) => [m.name, m.email, m.relationship]),
    ).toEqual([["Mira Patel", null, "Daughter"]]);
    // The point of the whole exercise: she is in the headcount.
    expect(stored.activeMemberCount).toBe(1);
  });

  it("refuses an address that is not one, and keeps the household unchanged", async () => {
    const host = await createUser();
    const family = await createFamily(host.id);

    const to = await redirectOf(() =>
      as(host.token, () =>
        addMemberAction(
          form({ familyId: family.id, name: "Ravi", email: "ravi@" }),
        ),
      ),
    );

    expect(to).toContain("error=email");
    expect((await listFamilies(host.id))[0].members).toEqual([]);
  });

  it("clears an email when the host empties the box", async () => {
    const host = await createUser();
    const family = await createFamily(host.id);
    const member = await createFamilyMember(family.id, {
      name: "Dev Patel",
      email: "dev@example.test",
    });

    await redirectOf(() =>
      as(host.token, () =>
        updateMemberAction(
          form({
            familyId: family.id,
            memberId: member.id,
            name: "Dev Patel",
            email: "",
          }),
        ),
      ),
    );

    const [stored] = await listFamilies(host.id);
    expect(stored.members[0].email).toBeNull();
  });

  it("will not let a host touch a member of another household", async () => {
    const host = await createUser();
    const stranger = await createUser();
    const theirs = await createFamily(stranger.id);
    const member = await createFamilyMember(theirs.id, { name: "Not Yours" });

    await redirectOf(() =>
      as(host.token, () =>
        updateMemberAction(
          form({ familyId: theirs.id, memberId: member.id, name: "Renamed" }),
        ),
      ),
    );

    const after = await getFamily(theirs.id, stranger.id);
    expect(after.ok && after.value.members[0].name).toBe("Not Yours");
  });
});

/** An RSVP from this household that names these people. */
/**
 * The household answers an event, person by person — which is what makes its
 * members referenced, and so retired rather than deleted when one is removed.
 */
async function answered(
  familyId: string,
  members: { id: string }[],
  ip: string,
) {
  const other = await createUser();
  const event = await createEvent(other.id);
  const { responseToken } = await createInvitation(event.id, familyId);
  const { status } = await callJson(submitRsvp, {
    url: `/api/v1/public/invitations/${responseToken}/rsvp`,
    params: { token: responseToken },
    json: {
      attendance: members.map((m) => ({ memberId: m.id, status: "YES" })),
    },
    ip,
  });
  expect(status).toBeLessThan(300);
}

describe("removing a member", () => {
  it("deletes one no response has ever named, and says nothing was kept", async () => {
    const host = await createUser();
    const family = await createFamily(host.id);
    const member = await createFamilyMember(family.id, { name: "Ravi Patel" });

    const to = await redirectOf(() =>
      as(host.token, () =>
        removeMemberAction(form({ familyId: family.id, memberId: member.id })),
      ),
    );

    expect(to).toBe(`/host/families/${family.id}?removed=1`);
    expect((await listFamilies(host.id))[0].members).toEqual([]);

    const html = await renderFamily(
      family.id,
      { token: host.token },
      { removed: "1" },
    );
    expect(html).toContain("Member removed");
    expect(html.toLowerCase()).toContain("nothing of theirs was kept");
  });

  it("retires one an answered RSVP names, and explains that instead of claiming it removed them", async () => {
    const host = await createUser();
    const family = await createFamily(host.id, { name: "The Patels" });
    const member = await createFamilyMember(family.id, { name: "Asha Patel" });
    await answered(family.id, [member], "203.0.113.41");

    const to = await redirectOf(() =>
      as(host.token, () =>
        removeMemberAction(form({ familyId: family.id, memberId: member.id })),
      ),
    );

    expect(to).toBe(`/host/families/${family.id}?retired=${member.id}`);

    // Still there, no longer counted.
    const [stored] = await listFamilies(host.id);
    expect(stored.members.map((m) => [m.name, m.isActive])).toEqual([
      ["Asha Patel", false],
    ]);
    expect(stored.activeMemberCount).toBe(0);
    expect(stored.memberCount).toBe(1);

    const html = await renderFamily(
      family.id,
      { token: host.token },
      { retired: member.id },
    );
    const lower = html.toLowerCase();
    // The host must be told which of the two happened, and why: a name still
    // in the list under the word "removed" reads as a broken app.
    expect(html).toContain("Asha Patel has been retired, not deleted");
    expect(lower).toContain("already names");
    expect(lower).not.toContain("member removed");
    // And the row itself is labelled, not silently unchanged.
    expect(html).toContain("Retired");
    expect(html).toContain("1 retired");
  });
});

describe("the household itself", () => {
  it("renames it", async () => {
    const host = await createUser();
    const family = await createFamily(host.id, { name: "Patels" });

    await redirectOf(() =>
      as(host.token, () =>
        renameFamilyAction(form({ familyId: family.id, name: "The Patels" })),
      ),
    );

    expect((await listFamilies(host.id))[0].name).toBe("The Patels");
  });

  it("asks before deleting, and only deletes on a POST", async () => {
    const host = await createUser();
    const family = await createFamily(host.id, { name: "The Patels" });
    await createFamilyMember(family.id, { name: "Asha" });

    // The confirmation step is a page, reachable without JavaScript, and
    // nothing is gone yet.
    const html = await renderFamily(
      family.id,
      { token: host.token },
      { confirm: "delete" },
    );
    expect(html.toLowerCase()).toContain("cannot be undone");
    expect(html).toContain("Yes, delete this household");
    expect(await listFamilies(host.id)).toHaveLength(1);

    const to = await redirectOf(() =>
      as(host.token, () => deleteFamilyAction(form({ familyId: family.id }))),
    );
    expect(to).toBe("/host/families?deleted=1");
    expect(await listFamilies(host.id)).toEqual([]);
  });

  it("refuses to delete a household the caller does not own", async () => {
    const host = await createUser();
    const stranger = await createUser();
    const theirs = await createFamily(stranger.id, { name: "The Strangers" });

    await redirectOf(() =>
      as(host.token, () => deleteFamilyAction(form({ familyId: theirs.id }))),
    );

    expect(await listFamilies(stranger.id)).toHaveLength(1);
  });
});
