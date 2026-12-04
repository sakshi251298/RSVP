import { describe, it, expect } from "vitest";
import { GET as me } from "@/app/api/v1/me/route";
import { POST as signUp } from "@/app/api/v1/auth/signup/route";
import { GET as listAccounts } from "@/app/api/v1/admin/accounts/route";
import { POST as assignRole } from "@/app/api/v1/admin/accounts/[id]/role/route";
import { GET as getFamily } from "@/app/api/v1/families/[id]/route";
import { GET as listFamilies } from "@/app/api/v1/families/route";
import { POST as addMember } from "@/app/api/v1/families/[id]/members/route";
import { POST as createFamilyRoute } from "@/app/api/v1/families/route";
import {
  POST as createEventRoute,
  GET as listEventsRoute,
} from "@/app/api/v1/events/route";
import { GET as dashboard } from "@/app/api/v1/events/[id]/dashboard/route";
import { callJson, callRoute } from "../helpers/call";
import {
  createEvent as eventRow,
  createFamily,
  createFamilyMember,
  createInvitation,
  createUser,
} from "../helpers/factories";

/**
 * What role an account has, and who decides.
 *
 * Tested through the routes rather than by reading the column, because the
 * question is what a caller can get the application to do and to tell them. A
 * test that asserted on `users.role` directly would pass against a signup that
 * stored USER and a `/me` that reported ADMIN.
 */

const PASSWORD = "a-perfectly-ordinary-passphrase";

/** Sign up for real and come back with the session the person was given. */
async function signUpWith(body: Record<string, unknown>): Promise<string> {
  const response = await callRoute(signUp, {
    url: "/api/v1/auth/signup",
    json: { password: PASSWORD, ...body },
    ip: "198.51.100.21",
  });
  expect(response.status).toBe(201);

  const cookie = response.headers.get("set-cookie") ?? "";
  const token = /rsvp_session=([^;]+)/.exec(cookie)?.[1];
  expect(token).toBeTruthy();
  return decodeURIComponent(token!);
}

describe("the role on an account", () => {
  it("is USER for an account that just signed up", async () => {
    const token = await signUpWith({ email: "ordinary@example.test" });

    const { status, body } = await callJson(me, {
      url: "/api/v1/me",
      token,
    });

    expect(status).toBe(200);
    expect(body.role).toBe("USER");
  });

  /**
   * The one that matters. Self-service signup is reachable by anybody with the
   * URL, so if it honoured a role in its body then administrator is a field
   * away and every other check in this ticket is decoration.
   *
   * The request is accepted rather than refused: the extra key is ignored, the
   * account is created, and it is a USER. Refusing would be defensible too,
   * but accepting-and-ignoring is what the schema already does to every other
   * unknown key, and the assertion that matters is the role it ended up with.
   */
  it("is USER even when the signup body asks for ADMIN", async () => {
    const token = await signUpWith({
      email: "ambitious@example.test",
      role: "ADMIN",
    });

    const { body } = await callJson(me, { url: "/api/v1/me", token });

    expect(body.role).toBe("USER");
  });

  it("is reported to the account it belongs to", async () => {
    const admin = await createUser({ role: "ADMIN" });

    const { status, body } = await callJson(me, {
      url: "/api/v1/me",
      token: admin.token,
    });

    expect(status).toBe(200);
    expect(body).toMatchObject({ id: admin.id, role: "ADMIN" });
  });
});

/**
 * The administrative routes, and who is refused them.
 *
 * 403 here rather than the 404 another host's event answers with, and the
 * difference is deliberate: a 404 hides *the existence of a resource*, which
 * is the right answer when the resource is somebody's household. `/admin/…`
 * is not a resource whose existence is private — it is the same path for
 * everybody and it is in the source — so hiding it buys nothing and costs the
 * refused caller any way of understanding why they were refused.
 */
describe("the admin account directory", () => {
  it("refuses a USER", async () => {
    const user = await createUser({ role: "USER" });

    const { status, body } = await callJson(listAccounts, {
      url: "/api/v1/admin/accounts",
      token: user.token,
    });

    expect(status).toBe(403);
    expect(body.error.code).toBe("FORBIDDEN");
    expect(body.accounts).toBeUndefined();
  });

  it("refuses a caller with no session at all", async () => {
    const { status } = await callJson(listAccounts, {
      url: "/api/v1/admin/accounts",
    });

    expect(status).toBe(401);
  });

  it("lets an ADMIN read it", async () => {
    const admin = await createUser({ role: "ADMIN", email: "boss@example.test" });
    await createUser({ role: "USER", email: "member@example.test" });

    const { status, body } = await callJson(listAccounts, {
      url: "/api/v1/admin/accounts",
      token: admin.token,
    });

    expect(status).toBe(200);
    const emails = body.accounts.map((a: { email: string }) => a.email);
    expect(emails).toContain("boss@example.test");
    expect(emails).toContain("member@example.test");
  });

  it("lets a MANAGER read it", async () => {
    const manager = await createUser({ role: "MANAGER" });

    const { status } = await callJson(listAccounts, {
      url: "/api/v1/admin/accounts",
      token: manager.token,
    });

    expect(status).toBe(200);
  });

  /**
   * The directory is a list of accounts and nothing more. An administrator
   * learning who has signed up must not thereby learn who is in their family
   * — that is the household's data, and no role grants it.
   */
  it("reports accounts without anybody's household or guest data", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const member = await createUser({ role: "USER" });
    const family = await createFamily(member.id, { name: "The Patels" });
    await createFamilyMember(family.id, { name: "Priya Patel" });

    const { body } = await callJson(listAccounts, {
      url: "/api/v1/admin/accounts",
      token: admin.token,
    });

    const serialised = JSON.stringify(body);
    expect(serialised).not.toContain("The Patels");
    expect(serialised).not.toContain("Priya Patel");
    expect(serialised).not.toContain(family.id);
  });

  it("never puts a password hash or a token on the wire", async () => {
    const admin = await createUser({ role: "ADMIN" });

    const { body } = await callJson(listAccounts, {
      url: "/api/v1/admin/accounts",
      token: admin.token,
    });

    for (const account of body.accounts) {
      expect(account.passwordHash).toBeUndefined();
      expect(account.verificationTokenHash).toBeUndefined();
    }
    expect(JSON.stringify(body)).not.toContain(admin.token);
  });
});

describe("assigning a role", () => {
  it("refuses a USER", async () => {
    const user = await createUser({ role: "USER" });
    const target = await createUser({ role: "USER" });

    const { status, body } = await callJson(assignRole, {
      url: `/api/v1/admin/accounts/${target.id}/role`,
      params: { id: target.id },
      json: { role: "ADMIN" },
      token: user.token,
    });

    expect(status).toBe(403);
    expect(body.error.code).toBe("FORBIDDEN");
  });

  /**
   * The MANAGER case is the one that proves the map is load-bearing: this
   * caller is allowed to *read* the directory and still refused the write, so
   * the route cannot be gated on "is an administrator of some kind".
   */
  it("refuses a MANAGER, who may read the directory but not write to it", async () => {
    const manager = await createUser({ role: "MANAGER" });
    const target = await createUser({ role: "USER" });

    const { status } = await callJson(assignRole, {
      url: `/api/v1/admin/accounts/${target.id}/role`,
      params: { id: target.id },
      json: { role: "ADMIN" },
      token: manager.token,
    });

    expect(status).toBe(403);
  });

  it("lets an ADMIN promote a USER to MANAGER", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const target = await createUser({ role: "USER" });

    const { status, body } = await callJson(assignRole, {
      url: `/api/v1/admin/accounts/${target.id}/role`,
      params: { id: target.id },
      json: { role: "MANAGER" },
      token: admin.token,
    });

    expect(status).toBe(200);
    expect(body).toMatchObject({ id: target.id, role: "MANAGER" });
  });

  it("refuses a role that is not one of the three", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const target = await createUser({ role: "USER" });

    const { status } = await callJson(assignRole, {
      url: `/api/v1/admin/accounts/${target.id}/role`,
      params: { id: target.id },
      json: { role: "SUPERUSER" },
      token: admin.token,
    });

    expect(status).toBe(422);
  });

  it("answers 404 for an account that does not exist", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const missing = "00000000-0000-4000-8000-000000000000";

    const { status } = await callJson(assignRole, {
      url: `/api/v1/admin/accounts/${missing}/role`,
      params: { id: missing },
      json: { role: "MANAGER" },
      token: admin.token,
    });

    expect(status).toBe(404);
  });

  it("answers 404 for a malformed account id", async () => {
    const admin = await createUser({ role: "ADMIN" });

    const { status } = await callJson(assignRole, {
      url: "/api/v1/admin/accounts/not-a-uuid/role",
      params: { id: "not-a-uuid" },
      json: { role: "MANAGER" },
      token: admin.token,
    });

    expect(status).toBe(404);
  });

  /**
   * An administrator cannot change their own role.
   *
   * It stops the obvious accident — the last ADMIN demoting themselves and
   * leaving an installation with nobody who can promote anyone — and it means
   * a promotion is always something one account did to another, which is what
   * an audit of this table will want to assume.
   */
  it("refuses an ADMIN changing their own role", async () => {
    const admin = await createUser({ role: "ADMIN" });

    const { status, body } = await callJson(assignRole, {
      url: `/api/v1/admin/accounts/${admin.id}/role`,
      params: { id: admin.id },
      json: { role: "USER" },
      token: admin.token,
    });

    expect(status).toBe(409);
    expect(body.error.code).toBe("CANNOT_CHANGE_OWN_ROLE");

    // And it really did not happen.
    const { body: mine } = await callJson(me, {
      url: "/api/v1/me",
      token: admin.token,
    });
    expect(mine.role).toBe("ADMIN");
  });
});

/**
 * Role changes take effect on the next request.
 *
 * There is nothing to invalidate, because the role is read from the `users`
 * row on every request rather than copied onto the session — so this test is
 * really asserting that no cache was introduced. The session token is the same
 * one throughout: no re-signin, no new cookie.
 */
describe("a role change", () => {
  it("takes effect on the very next request, on the same session", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const target = await createUser({ role: "USER" });

    // Refused now.
    expect(
      (
        await callJson(listAccounts, {
          url: "/api/v1/admin/accounts",
          token: target.token,
        })
      ).status,
    ).toBe(403);

    await callJson(assignRole, {
      url: `/api/v1/admin/accounts/${target.id}/role`,
      params: { id: target.id },
      json: { role: "MANAGER" },
      token: admin.token,
    });

    // Allowed on the next request, with no new session.
    expect(
      (
        await callJson(listAccounts, {
          url: "/api/v1/admin/accounts",
          token: target.token,
        })
      ).status,
    ).toBe(200);

    const { body } = await callJson(me, { url: "/api/v1/me", token: target.token });
    expect(body.role).toBe("MANAGER");
  });

  it("revokes access on the next request when a role is taken away", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const target = await createUser({ role: "MANAGER" });

    expect(
      (
        await callJson(listAccounts, {
          url: "/api/v1/admin/accounts",
          token: target.token,
        })
      ).status,
    ).toBe(200);

    await callJson(assignRole, {
      url: `/api/v1/admin/accounts/${target.id}/role`,
      params: { id: target.id },
      json: { role: "USER" },
      token: admin.token,
    });

    expect(
      (
        await callJson(listAccounts, {
          url: "/api/v1/admin/accounts",
          token: target.token,
        })
      ).status,
    ).toBe(403);
  });
});

/**
 * # The one that matters
 *
 * An ADMIN is not the owner of somebody's household, and being an ADMIN does
 * not make them one.
 *
 * This is the single most likely thing for a roles ticket to get wrong: the
 * natural-feeling `OR role === "ADMIN"` dropped into the ownership check,
 * which reads like generosity and is in fact a privacy breach — the whole
 * reason another user's family answers 404 rather than 403 is that the
 * existence of their household is itself private.
 *
 * So the assertion is 404, exactly what an unrelated USER gets, and the
 * admin's own ability to read their own households is asserted alongside it so
 * that this cannot pass by the routes being broken for everybody.
 */
describe("an ADMIN and somebody else's household", () => {
  it("cannot read it: the same 404 any stranger gets", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const owner = await createUser({ role: "USER" });
    const family = await createFamily(owner.id, { name: "The Patels" });
    await createFamilyMember(family.id, { name: "Priya Patel" });

    const asAdmin = await callJson(getFamily, {
      url: `/api/v1/families/${family.id}`,
      params: { id: family.id },
      token: admin.token,
    });

    expect(asAdmin.status).toBe(404);
    expect(JSON.stringify(asAdmin.body)).not.toContain("Priya Patel");

    // Identical to what an unrelated ordinary account gets. The point is that
    // the role made no difference at all.
    const stranger = await createUser({ role: "USER" });
    const asStranger = await callJson(getFamily, {
      url: `/api/v1/families/${family.id}`,
      params: { id: family.id },
      token: stranger.token,
    });

    expect(asAdmin.status).toBe(asStranger.status);
    expect(asAdmin.body).toEqual(asStranger.body);

    // And the owner can still read it, so the above is not everything being
    // broken.
    const asOwner = await callJson(getFamily, {
      url: `/api/v1/families/${family.id}`,
      params: { id: family.id },
      token: owner.token,
    });
    expect(asOwner.status).toBe(200);
    expect(asOwner.body.members[0].name).toBe("Priya Patel");
  });

  it("cannot read its member list through the household list either", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const owner = await createUser({ role: "USER" });
    await createFamily(owner.id, { name: "The Patels" });

    const { status, body } = await callJson(listFamilies, {
      url: "/api/v1/families",
      token: admin.token,
    });

    expect(status).toBe(200);
    // The admin's own list, which is empty. Not everybody's.
    expect(body.families).toEqual([]);
  });

  it("cannot write to it", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const owner = await createUser({ role: "USER" });
    const family = await createFamily(owner.id);

    const { status } = await callJson(addMember, {
      url: `/api/v1/families/${family.id}/members`,
      params: { id: family.id },
      json: { name: "Someone The Admin Added" },
      token: admin.token,
    });

    expect(status).toBe(404);
  });

  it("can still run its own households, like anybody else", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const own = await createFamily(admin.id, { name: "The Admins" });

    const { status, body } = await callJson(getFamily, {
      url: `/api/v1/families/${own.id}`,
      params: { id: own.id },
      token: admin.token,
    });

    expect(status).toBe(200);
    expect(body.name).toBe("The Admins");
  });
});

/**
 * The host capabilities, exercised by each role through the real routes.
 *
 * `family:manage` and `event:host` are in the permission map because they are
 * what the requirements say a USER *is* — "create and host own events, manage
 * own family" — and the services consult them. Today all three roles hold
 * both, so these tests are not hunting for a refusal; they are the guard that
 * introducing roles did not take hosting away from anybody, and the thing that
 * fails if a future edit to the map drops a grant it should not have.
 */
describe("every signed-in role can still run its own households and events", () => {
  for (const role of ["USER", "MANAGER", "ADMIN"] as const) {
    it(`lets a ${role} create a household`, async () => {
      const actor = await createUser({ role });

      const { status, body } = await callJson(createFamilyRoute, {
        url: "/api/v1/families",
        json: { name: `The ${role}s` },
        token: actor.token,
      });

      expect(status).toBe(201);
      expect(body.name).toBe(`The ${role}s`);
    });

    it(`lets a ${role} create an event`, async () => {
      const actor = await createUser({ role });

      const { status, body } = await callJson(createEventRoute, {
        url: "/api/v1/events",
        json: { title: `A ${role} party`, timezone: "America/Chicago" },
        token: actor.token,
      });

      expect(status).toBe(201);
      expect(body.title).toBe(`A ${role} party`);
    });
  }

  /**
   * The role gate did not swallow the verification gate. Both conditions are
   * checked, and an unverified ADMIN is still refused — a role is not a way
   * round proving your address.
   */
  it("still refuses an unverified ADMIN an event", async () => {
    const admin = await createUser({ role: "ADMIN", verified: false });

    const { status, body } = await callJson(createEventRoute, {
      url: "/api/v1/events",
      json: { title: "Premature", timezone: "America/Chicago" },
      token: admin.token,
    });

    expect(status).toBe(403);
    expect(body.error.code).toBe("EMAIL_UNVERIFIED");
  });
});

/**
 * The same proof for the other ownership-scoped resource: an event and its
 * guest list.
 *
 * Households are where this ticket's warning was aimed, but an event dashboard
 * is the page that names *other people's relatives* and their answers, so it is
 * the more sensitive of the two. The rule is identical and so is the test: a
 * role is not ownership.
 */
describe("an ADMIN and somebody else's event", () => {
  it("cannot read its guest list: the same 404 any stranger gets", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const host = await createUser({ role: "USER" });
    const event = await eventRow(host.id, { title: "The Patel wedding" });
    const family = await createFamily(host.id, { name: "The Guests" });
    const member = await createFamilyMember(family.id, { name: "Rohan Guest" });
    await createInvitation(event.id, family.id);

    const asAdmin = await callJson(dashboard, {
      url: `/api/v1/events/${event.id}/dashboard`,
      params: { id: event.id },
      token: admin.token,
    });

    expect(asAdmin.status).toBe(404);
    const serialised = JSON.stringify(asAdmin.body);
    expect(serialised).not.toContain("Rohan Guest");
    expect(serialised).not.toContain(member.id);

    // And the host still can, so this is not the route being broken.
    const asHost = await callJson(dashboard, {
      url: `/api/v1/events/${event.id}/dashboard`,
      params: { id: event.id },
      token: host.token,
    });
    expect(asHost.status).toBe(200);
  });

  it("does not see it in their own event list", async () => {
    const admin = await createUser({ role: "ADMIN" });
    const host = await createUser({ role: "USER" });
    await eventRow(host.id, { title: "Not the admin's party" });

    const { status, body } = await callJson(listEventsRoute, {
      url: "/api/v1/events",
      token: admin.token,
    });

    expect(status).toBe(200);
    expect(body.events).toEqual([]);
  });
});
