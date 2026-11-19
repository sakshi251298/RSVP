import { describe, it, expect } from "vitest";
import {
  POST as START_SESSION,
  DELETE as END_SESSION,
} from "@/app/api/v1/session/route";
import { GET as DASHBOARD } from "@/app/api/v1/events/[id]/dashboard/route";
import { SESSION_COOKIE } from "@/auth/session-cookie";
import { callRoute, callJson } from "../helpers/call";
import { createUser, createEvent } from "../helpers/factories";

/**
 * How a browser carries the host's session.
 *
 * The dashboard used to take the session token as `?token=` in the query
 * string, which put a live credential into browser history, the server's access
 * log and every proxy on the way. This endpoint trades the bearer token for an
 * HttpOnly cookie once, and the credential is never in a URL again — nor
 * readable by script, which is the other half of why a cookie is better here
 * than anything the page could hold.
 */
const cookieFor = (response: Response) => response.headers.get("set-cookie");

describe("the session cookie", () => {
  it("is set from a valid bearer token, and cannot be read by script", async () => {
    const user = await createUser();

    const response = await callRoute(START_SESSION, {
      url: "/api/v1/session",
      method: "POST",
      token: user.token,
    });
    expect(response.status).toBe(204);

    const cookie = cookieFor(response);
    expect(cookie).toContain(`${SESSION_COOKIE}=${user.token}`);
    expect(cookie?.toLowerCase()).toContain("httponly");
    expect(cookie?.toLowerCase()).toContain("samesite=lax");
    expect(cookie?.toLowerCase()).toContain("path=/");
  });

  it("is refused to anyone without a live session", async () => {
    const anonymous = await callRoute(START_SESSION, {
      url: "/api/v1/session",
      method: "POST",
    });
    expect(anonymous.status).toBe(401);
    expect(cookieFor(anonymous)).toBeNull();

    const bogus = await callRoute(START_SESSION, {
      url: "/api/v1/session",
      method: "POST",
      token: "not-a-real-token",
    });
    expect(bogus.status).toBe(401);
    expect(cookieFor(bogus)).toBeNull();
  });

  it("is cleared on sign-out", async () => {
    const user = await createUser();

    const response = await callRoute(END_SESSION, {
      url: "/api/v1/session",
      method: "DELETE",
      token: user.token,
    });
    expect(response.status).toBe(204);

    const cookie = cookieFor(response);
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    expect(cookie).toContain("Max-Age=0");
  });

  it("authenticates the host's own reads, so the export link needs no token in its URL", async () => {
    const user = await createUser();
    const event = await createEvent(user.id, { title: "Diwali at the Patels" });

    const exported = await callJson(DASHBOARD, {
      url: `/api/v1/events/${event.id}/dashboard`,
      params: { id: event.id },
      headers: { cookie: `${SESSION_COOKIE}=${user.token}` },
    });
    expect(exported.status).toBe(200);

    const withoutCookie = await callJson(DASHBOARD, {
      url: `/api/v1/events/${event.id}/dashboard`,
      params: { id: event.id },
    });
    expect(withoutCookie.status).toBe(401);

    const withRubbish = await callJson(DASHBOARD, {
      url: `/api/v1/events/${event.id}/dashboard`,
      params: { id: event.id },
      headers: { cookie: `${SESSION_COOKIE}=not-a-real-token` },
    });
    expect(withRubbish.status).toBe(401);
  });

  it("is not a way around a revoked or expired session", async () => {
    const user = await createUser();
    const event = await createEvent(user.id);
    const { createSession } = await import("../helpers/factories");

    const expired = await createSession(user.id, {
      expiresAt: new Date(Date.now() - 1000),
    });
    const revoked = await createSession(user.id, { revokedAt: new Date() });

    for (const dead of [expired, revoked]) {
      const { status } = await callJson(DASHBOARD, {
        url: `/api/v1/events/${event.id}/dashboard`,
        params: { id: event.id },
        headers: { cookie: `${SESSION_COOKIE}=${dead}` },
      });
      expect(status).toBe(401);
    }
  });
});
