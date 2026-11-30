import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { GET as getEvent, PATCH as patchEvent } from "@/app/api/v1/events/[id]/route";
import { GET as getDashboard } from "@/app/api/v1/events/[id]/dashboard/route";
import {
  GET as listInvitations,
  POST as createInvitation,
} from "@/app/api/v1/events/[id]/invitations/route";
import { DELETE as revokeInvitation } from "@/app/api/v1/events/[id]/invitations/[invId]/route";
import {
  GET as getFamily,
  PATCH as patchFamily,
  DELETE as deleteFamily,
} from "@/app/api/v1/families/[id]/route";
import { POST as addMember } from "@/app/api/v1/families/[id]/members/route";
import {
  PATCH as patchMember,
  DELETE as deleteMember,
} from "@/app/api/v1/families/[id]/members/[memberId]/route";
import DashboardPage from "@/app/host/events/[id]/dashboard/page";
import { callJson, callRoute } from "../helpers/call";
import { createUser, createEvent, createFamily } from "../helpers/factories";

/**
 * A malformed id in the path is a 404, not a 500.
 *
 * Every `[id]` segment here is fed straight to a query against a `uuid`
 * column. Postgres raises `22P02 invalid input syntax for type uuid` for
 * anything that is not one, and nothing caught it — so `/api/v1/events/
 * not-a-uuid` answered 500 with a database error message in the log, for what
 * is really just a bad link.
 *
 * 404 and not 400, because this codebase already decided that another user's
 * resource is a 404 rather than a 403: the existence of someone else's event
 * is itself private. A malformed id must not be distinguishable from one that
 * is merely absent, or the status code becomes an oracle that tells a prober
 * which of their guesses were well-formed.
 *
 * These cases are all authenticated. An unauthenticated caller is refused
 * before the id is ever read, which is correct and is not what this file is
 * about.
 */

const MALFORMED = [
  "not-a-uuid",
  "123",
  "",
  "00000000-0000-0000-0000-00000000000", // one digit short
  "zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz", // right shape, not hex
  "'; drop table events; --",
];

const jar = vi.hoisted(() => ({ token: null as string | null }));

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "rsvp_session" && jar.token
        ? { name, value: jar.token }
        : undefined,
  }),
}));

describe("a malformed id in the path is 404, never 500", () => {
  it("refuses every malformed event id on GET /events/{id}", async () => {
    const user = await createUser();

    for (const id of MALFORMED) {
      const { status, body } = await callJson(getEvent, {
        url: `/api/v1/events/${id}`,
        params: { id },
        token: user.token,
      });

      expect(status, `GET /events/${JSON.stringify(id)}`).toBe(404);
      expect(body.error.code).toBe("NOT_FOUND");
      // Never the database's words. A 22P02 message names the column and the
      // offending literal; neither belongs in a guest-facing response.
      expect(JSON.stringify(body)).not.toMatch(/uuid|22P02|syntax/i);
    }
  });

  it("refuses a malformed id on every id-bearing event route", async () => {
    const user = await createUser();
    const event = await createEvent(user.id);
    const bad = "not-a-uuid";

    const cases: Array<[string, () => Promise<{ status: number }>]> = [
      ["PATCH /events/{id}", () =>
        callJson(patchEvent, {
          url: `/api/v1/events/${bad}`,
          params: { id: bad },
          method: "PATCH",
          json: { title: "Renamed" },
          token: user.token,
        })],
      ["GET /events/{id}/dashboard", () =>
        callJson(getDashboard, {
          url: `/api/v1/events/${bad}/dashboard`,
          params: { id: bad },
          token: user.token,
        })],
      ["GET /events/{id}/invitations", () =>
        callJson(listInvitations, {
          url: `/api/v1/events/${bad}/invitations`,
          params: { id: bad },
          token: user.token,
        })],
      ["POST /events/{id}/invitations", () =>
        callJson(createInvitation, {
          url: `/api/v1/events/${bad}/invitations`,
          params: { id: bad },
          json: { familyIds: [] },
          token: user.token,
        })],
      // A well-formed event with a malformed invitation id, and the reverse:
      // either segment alone is enough to refuse.
      ["DELETE /events/{id}/invitations/{invId} — bad invId", () =>
        callJson(revokeInvitation, {
          url: `/api/v1/events/${event.id}/invitations/${bad}`,
          params: { id: event.id, invId: bad },
          method: "DELETE",
          token: user.token,
        })],
      ["DELETE /events/{id}/invitations/{invId} — bad event id", () =>
        callJson(revokeInvitation, {
          url: `/api/v1/events/${bad}/invitations/${bad}`,
          params: { id: bad, invId: bad },
          method: "DELETE",
          token: user.token,
        })],
    ];

    for (const [label, run] of cases) {
      const { status } = await run();
      expect(status, label).toBe(404);
    }
  });

  it("refuses a malformed id on every id-bearing family route", async () => {
    const user = await createUser();
    const family = await createFamily(user.id);
    const bad = "not-a-uuid";

    const cases: Array<[string, () => Promise<{ status: number }>]> = [
      ["GET /families/{id}", () =>
        callJson(getFamily, {
          url: `/api/v1/families/${bad}`,
          params: { id: bad },
          token: user.token,
        })],
      ["PATCH /families/{id}", () =>
        callJson(patchFamily, {
          url: `/api/v1/families/${bad}`,
          params: { id: bad },
          method: "PATCH",
          json: { name: "Renamed" },
          token: user.token,
        })],
      ["DELETE /families/{id}", () =>
        callJson(deleteFamily, {
          url: `/api/v1/families/${bad}`,
          params: { id: bad },
          method: "DELETE",
          token: user.token,
        })],
      ["POST /families/{id}/members", () =>
        callJson(addMember, {
          url: `/api/v1/families/${bad}/members`,
          params: { id: bad },
          json: { name: "Asha Patel" },
          token: user.token,
        })],
      ["PATCH /families/{id}/members/{memberId} — bad memberId", () =>
        callJson(patchMember, {
          url: `/api/v1/families/${family.id}/members/${bad}`,
          params: { id: family.id, memberId: bad },
          method: "PATCH",
          json: { name: "Asha Patel" },
          token: user.token,
        })],
      ["DELETE /families/{id}/members/{memberId} — bad memberId", () =>
        callJson(deleteMember, {
          url: `/api/v1/families/${family.id}/members/${bad}`,
          params: { id: family.id, memberId: bad },
          method: "DELETE",
          token: user.token,
        })],
      ["DELETE /families/{id}/members/{memberId} — bad family id", () =>
        callJson(deleteMember, {
          url: `/api/v1/families/${bad}/members/${bad}`,
          params: { id: bad, memberId: bad },
          method: "DELETE",
          token: user.token,
        })],
    ];

    for (const [label, run] of cases) {
      const { status } = await run();
      expect(status, label).toBe(404);
    }
  });

  it("refuses a malformed id before reading the body, so a bad body cannot mask it", async () => {
    const user = await createUser();
    const bad = "not-a-uuid";

    // The id is refused whatever the body is. Were the order the other way
    // round, a malformed id with valid JSON would still reach the database.
    const response = await callRoute(patchEvent, {
      url: `/api/v1/events/${bad}`,
      params: { id: bad },
      method: "PATCH",
      headers: { "content-type": "application/json" },
      token: user.token,
    });

    expect(response.status).toBe(404);
  });

  it("tells the host's dashboard page nothing about a malformed event id", async () => {
    const user = await createUser();
    jar.token = user.token;

    // The page is a server component and queries the same uuid column; an
    // unhandled 22P02 there is a Next error screen, not a 500 body.
    const markup = renderToStaticMarkup(
      await DashboardPage({
        params: Promise.resolve({ id: "not-a-uuid" }),
        searchParams: Promise.resolve({}),
      }),
    );

    expect(markup).toContain("Event not found");
  });
});
