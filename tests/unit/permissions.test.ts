import { describe, it, expect } from "vitest";
import { USER_ROLES, type UserRole } from "@/db/schema";
import { ACTIONS, PERMISSIONS, can, type Action } from "@/auth/permissions";

/**
 * The permission matrix, read directly.
 *
 * A pure function over two enums, so it is tested as one: no database, no
 * request, no route. The companion tests at the HTTP boundary prove the routes
 * actually consult it; these prove it says the right thing.
 */

describe("the permission map", () => {
  it("has an entry for every role", () => {
    for (const role of USER_ROLES) {
      expect(PERMISSIONS[role], `no entry for ${role}`).toBeDefined();
    }
    expect(Object.keys(PERMISSIONS).sort()).toEqual([...USER_ROLES].sort());
  });

  it("grants only actions it has declared", () => {
    for (const role of USER_ROLES) {
      for (const action of PERMISSIONS[role]) {
        expect(ACTIONS, `${role} is granted undeclared ${action}`).toContain(
          action,
        );
      }
    }
  });

  it("refuses an action nobody declared", () => {
    expect(can("ADMIN", "accounts:invent-something" as Action)).toBe(false);
  });

  /**
   * A role that has somehow arrived from outside the type system — a column
   * hand-edited in psql, a row from a future migration read by today's code —
   * is refused everything rather than defaulting to a USER's grants. Denying
   * is the answer that cannot be exploited.
   */
  it("refuses an unrecognised role everything", () => {
    for (const action of ACTIONS) {
      expect(can("SUPERUSER" as UserRole, action)).toBe(false);
    }
  });
});

describe("what each role may do", () => {
  it("lets every signed-in role run their own households and events", () => {
    for (const role of USER_ROLES) {
      expect(can(role, "family:manage")).toBe(true);
      expect(can(role, "event:host")).toBe(true);
    }
  });

  it("lets an ADMIN read the account directory and assign roles", () => {
    expect(can("ADMIN", "accounts:read")).toBe(true);
    expect(can("ADMIN", "accounts:assign-role")).toBe(true);
  });

  it("lets a MANAGER read the account directory but not assign roles", () => {
    expect(can("MANAGER", "accounts:read")).toBe(true);
    expect(can("MANAGER", "accounts:assign-role")).toBe(false);
  });

  it("gives a USER neither", () => {
    expect(can("USER", "accounts:read")).toBe(false);
    expect(can("USER", "accounts:assign-role")).toBe(false);
  });
});

/**
 * The invariant this whole ticket turns on, asserted against the map rather
 * than against a route.
 *
 * Roles sit **alongside** ownership. An ADMIN administers accounts; they are
 * not thereby the owner of anybody's household, and no amount of role grants
 * anything about another person's family or event. So: an ADMIN must hold
 * exactly the same household-and-event actions a plain USER holds — no more.
 *
 * This fails loudly the day somebody adds a `family:read-any` action and hands
 * it to ADMIN, which is the single most likely way this design gets quietly
 * undone. It is not a restatement of the map: it is a rule the map has to obey,
 * and a new row that broke it would still be a perfectly consistent map.
 */
describe("roles do not override ownership", () => {
  const ownershipScoped = (action: Action) =>
    action.startsWith("family:") || action.startsWith("event:");

  it("gives an ADMIN no household or event capability a USER lacks", () => {
    for (const action of ACTIONS.filter(ownershipScoped)) {
      expect(
        can("ADMIN", action),
        `ADMIN and USER differ on ${action}`,
      ).toBe(can("USER", action));
    }
  });

  it("gives a MANAGER no household or event capability a USER lacks", () => {
    for (const action of ACTIONS.filter(ownershipScoped)) {
      expect(can("MANAGER", action)).toBe(can("USER", action));
    }
  });

  /**
   * Said once more as a flat assertion, because the loops above would both
   * pass vacuously if somebody deleted the household actions from the map.
   */
  it("declares at least the household and event actions it is scoping", () => {
    expect(ACTIONS.filter(ownershipScoped).length).toBeGreaterThanOrEqual(2);
  });
});
