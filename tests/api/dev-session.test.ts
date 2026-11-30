import { describe, it, expect, afterEach, vi } from "vitest";
import { GET as devSession } from "@/app/api/v1/dev/session/route";
import { currentUserForRead, SESSION_COOKIE } from "@/auth/session-cookie";
import { callRoute } from "../helpers/call";
import { createUser, createSession } from "../helpers/factories";

/**
 * A development-only door to the host dashboard.
 *
 * There is no login flow in this project by ruling, and the session cookie is
 * only obtainable from `POST /api/v1/session` with a bearer token — which a
 * browser cannot be made to send by typing a URL. So a human could not reach
 * the dashboard in a browser at all without a terminal and a curl invocation.
 *
 * This is a testing convenience and NOT a login: it creates no session, grants
 * nothing, and verifies the token it is given against the same `sessions`
 * lookup every other path uses. It puts a credential in a query string, which
 * is exactly what this codebase moved away from — acceptable only because it
 * cannot exist in production, which is what the first test here pins.
 */

afterEach(() => {
  vi.unstubAllEnvs();
});

const open = (query: string, headers: Record<string, string> = {}) =>
  callRoute(devSession, {
    url: `/api/v1/dev/session?${query}`,
    headers,
  });

const cookieOf = (response: Response) => response.headers.get("set-cookie");

describe("the development-only session route", () => {
  it("refuses outright in production", async () => {
    const user = await createUser();
    vi.stubEnv("NODE_ENV", "production");

    const response = await open(
      `token=${encodeURIComponent(user.token)}&to=/host/events/x/dashboard`,
    );

    // Not a redirect, and above all no cookie: in production this route does
    // not exist. A convenience that can hand out a session for a token in a URL
    // must not be reachable where the URLs are real.
    expect(response.status).toBe(404);
    expect(cookieOf(response)).toBeNull();
    expect(response.headers.get("location")).toBeNull();
  });

  it("sets the session cookie and redirects in development", async () => {
    const user = await createUser();
    vi.stubEnv("NODE_ENV", "development");

    const response = await open(
      `token=${encodeURIComponent(user.token)}&to=/host/events/abc/dashboard`,
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/host/events/abc/dashboard");

    const cookie = cookieOf(response);
    expect(cookie).toContain(`${SESSION_COOKIE}=`);
    // The same cookie the real endpoint sets — HttpOnly, so script cannot read
    // it even in development.
    expect(cookie).toContain("HttpOnly");
  });

  it("sets a cookie the rest of the app actually accepts", async () => {
    const user = await createUser();
    vi.stubEnv("NODE_ENV", "development");

    const response = await open(`token=${encodeURIComponent(user.token)}`);
    const cookie = cookieOf(response)!;

    // Replay it the way a browser would, and check the ordinary read path
    // recognises the host.
    const asBrowser = new Request("http://localhost/host", {
      headers: { cookie: cookie.split(";")[0] },
    });
    const seen = await currentUserForRead(asBrowser);
    expect(seen?.id).toBe(user.id);
  });

  it("defaults to the site root when no path is given", async () => {
    const user = await createUser();
    vi.stubEnv("NODE_ENV", "development");

    const response = await open(`token=${encodeURIComponent(user.token)}`);
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/");
  });

  it("refuses a token that is not a live session, and sets no cookie", async () => {
    const user = await createUser();
    const expired = await createSession(user.id, {
      expiresAt: new Date(Date.now() - 1000),
    });
    const revoked = await createSession(user.id, { revokedAt: new Date() });
    vi.stubEnv("NODE_ENV", "development");

    for (const token of ["", "not-a-token", expired, revoked]) {
      const response = await open(`token=${encodeURIComponent(token)}`);
      expect(response.status, token || "(empty)").toBe(401);
      expect(cookieOf(response), token || "(empty)").toBeNull();
    }
  });

  it("will not redirect off this site", async () => {
    const user = await createUser();
    vi.stubEnv("NODE_ENV", "development");

    // An open redirect is an open redirect even in development, and this one
    // would come with a live session cookie attached.
    const elsewhere = [
      "https://evil.test/steal",
      "//evil.test/steal",
      "http://localhost:3000/host", // absolute, even same-origin
      "/\\evil.test",
      "\\\\evil.test",
      "javascript:alert(1)",
    ];

    for (const to of elsewhere) {
      const response = await open(
        `token=${encodeURIComponent(user.token)}&to=${encodeURIComponent(to)}`,
      );
      expect(response.status, to).toBe(400);
      expect(cookieOf(response), to).toBeNull();
    }
  });

  it("keeps the query and fragment of a relative path", async () => {
    const user = await createUser();
    vi.stubEnv("NODE_ENV", "development");

    const to = "/host/events/abc/dashboard?status=YES,NO";
    const response = await open(
      `token=${encodeURIComponent(user.token)}&to=${encodeURIComponent(to)}`,
    );

    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(to);
  });
});
