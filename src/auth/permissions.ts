import { USER_ROLES, type UserRole } from "@/db/schema";

/**
 * The permission matrix. One map, from role to permitted action, and the only
 * place in this application where that question is answered.
 *
 * ## Roles sit alongside ownership. They do not replace it.
 *
 * This is the thing to understand before changing anything in this file.
 *
 * Every row this app protects is already protected by **ownership**:
 * `families.owner_id` and `events.host_id`. The services enforce it by
 * scoping their own queries — `services/families` has no unscoped read of a
 * family anywhere in it — and a resource belonging to somebody else answers
 * **404, not 403**, because the existence of another person's household is
 * itself private.
 *
 * Roles are a second, orthogonal question, and they are about a different kind
 * of object. Ownership answers "is this row yours?". A role answers "may you
 * operate the administrative parts of this service at all?". The two are
 * combined with AND, never with OR:
 *
 *     may act  =  role permits the action  AND  the row is yours
 *
 * So there is deliberately **no action in this map that reads or writes
 * another person's household, event or guest list**, and an ADMIN therefore
 * cannot read one. Not because a check happens to refuse them, but because
 * there is no permission that would let anybody past `owner_id`, and no code
 * path that consults a role when deciding whether a family belongs to a
 * caller. An ADMIN asking for a stranger's household gets the same 404 a
 * stranger gets, and `tests/api/roles.test.ts` proves it.
 *
 * If a future ticket genuinely needs an administrator to see somebody's guest
 * list — a support request, a legal hold — that is a new action here, a new
 * code path in the service that takes it, an audit record, and a conversation
 * about telling the household. It is emphatically not an `OR role === "ADMIN"`
 * added to `ownedFamily`. The reason this note is this long is that the
 * one-line version of that change is very easy to write and almost impossible
 * to notice in review.
 *
 * ## Why one map rather than a check per route
 *
 * A route that decides for itself is a route that can disagree, and the
 * disagreement is invisible until somebody goes looking. With the matrix here:
 * the policy can be read in one screen without opening a single handler;
 * adding a role makes `PERMISSIONS` fail to typecheck until every action has
 * been considered for it, so a new role cannot inherit a default by accident;
 * and the tests assert on the policy itself rather than on nineteen
 * route-shaped restatements of it.
 *
 * ## This module decides nothing about identity
 *
 * `can` is a pure function of a role and an action. It does no I/O, reads no
 * request, and cannot tell you who is calling — which is what keeps it
 * testable as a table. Fetching the caller's role and refusing them is
 * `services/authorization`, and that refusal is in the result type of every
 * operation that needs it, so a new caller cannot forget the check without
 * failing to compile.
 */

/**
 * Every protected action in the application, named once.
 *
 * Coarse on purpose. These are capabilities a role either has or does not —
 * "may run households", not "may rename a household" — because a matrix with a
 * row per endpoint is a matrix nobody reads, and the per-row questions
 * (*which* household?) are ownership questions that this map must not pretend
 * to answer.
 */
export const ACTIONS = [
  /**
   * Keep and run one's **own** households: create, rename, delete, add and
   * retire members.
   *
   * Every signed-in role has it, including ADMIN, because an administrator is
   * also a person with relatives. The word "own" is carried by `owner_id` in
   * the service, not by this permission — holding this grants nothing about
   * anybody else's household.
   */
  "family:manage",

  /**
   * Host one's **own** events: create them, invite households, read the
   * resulting dashboard. Scoped by `host_id` in the service, exactly as above.
   *
   * Note that this is not the only gate on creating an event: an account must
   * also have proved its email address (KAN-16). Two independent conditions,
   * both checked, neither standing in for the other.
   */
  "event:host",

  /**
   * Read the account directory: who has an account, their role, whether they
   * have verified their address.
   *
   * This is the administrative read, and it is worth being precise about what
   * it does and does not expose. It lists **accounts** — the people who signed
   * up. It does not expose anybody's households, family members, events or
   * guest lists; there is no action in this map that does. A guest who was
   * invited but never signed up has no account and does not appear here at
   * all, which is the correct answer: a guest's details belong to the
   * household that entered them.
   */
  "accounts:read",

  /** Promote or demote another account. See `services/authorization`. */
  "accounts:assign-role",
] as const;

export type Action = (typeof ACTIONS)[number];

/**
 * Role to permitted actions.
 *
 * `Record<UserRole, ...>` rather than a partial map, so adding a role to
 * `USER_ROLES` is a type error here until somebody decides what it may do. A
 * role that silently fell through to "nothing" would be the safe direction,
 * but a role that silently fell through to a *copy of USER's grants* is how
 * these tables rot, and neither is a decision anybody made on purpose.
 *
 * Listed least-privileged first, and each row is written out in full rather
 * than spread from the one above it. Inheritance (`...PERMISSIONS.USER`) reads
 * well and hides exactly the thing a reviewer is here to check: it makes every
 * grant to the junior role an invisible grant to the senior one. The repetition
 * is the point — this table is meant to be audited by eye.
 */
export const PERMISSIONS: Record<UserRole, readonly Action[]> = {
  /**
   * The ordinary account, and what almost every row in `users` is: hosts their
   * own events, runs their own households, sees their own guest lists. Nothing
   * administrative.
   */
  USER: ["family:manage", "event:host"],

  /**
   * The requirements describe MANAGER as "elevated, explicitly scoped
   * operational access to events", and record the exact scope as an **open
   * decision**. So this row is deliberately narrow: a USER's capabilities,
   * plus the ability to *read* the account directory, and nothing else.
   *
   * Reading rather than writing because an unresolved decision should land on
   * the reversible side, and specifically **not** a scope over other people's
   * events: "operational access to events" is the phrase an implementer is
   * most tempted to read as "somebody else's events", and inventing that here
   * would quietly undo the ownership rule this ticket exists to preserve.
   * Whatever the decision turns out to be, it should be made by someone who
   * can answer "and is the household told?" — not settled by default in this
   * file.
   */
  MANAGER: ["family:manage", "event:host", "accounts:read"],

  /**
   * Administers **accounts**: who exists, and what role they hold.
   *
   * Note what is absent, and read the module note above for why: no household,
   * event or guest-list action beyond the ones a USER has over their own. An
   * ADMIN has more power over the service and exactly the same power over your
   * family as anybody else — which is to say, none.
   */
  ADMIN: [
    "family:manage",
    "event:host",
    "accounts:read",
    "accounts:assign-role",
  ],
};

/**
 * May this role do this?
 *
 * Total and closed: an unrecognised role or an unknown action is `false`. The
 * types make both unreachable from inside this codebase, and the runtime still
 * denies them, because the role arrives from a database column and the one
 * thing that must not happen is a value nobody anticipated being read as
 * permission.
 */
export function can(role: UserRole, action: Action): boolean {
  if (!isRole(role)) return false;
  return PERMISSIONS[role].includes(action);
}

/**
 * Is this one of the roles we know?
 *
 * Not exported: every value that enters this application from outside is
 * already parsed against `USER_ROLES` by the route's schema, and the role on a
 * `CurrentUser` comes from a column Drizzle has typed. This exists for the
 * runtime belt-and-braces in `can` above, and exporting it would invite a
 * caller to validate a role *instead of* parsing one.
 */
function isRole(value: unknown): value is UserRole {
  return (
    typeof value === "string" && (USER_ROLES as readonly string[]).includes(value)
  );
}
