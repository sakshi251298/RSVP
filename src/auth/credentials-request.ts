/**
 * Reading a sign-in or signup body, and answering it in the shape the caller
 * speaks.
 *
 * Two kinds of caller post to these routes:
 *
 *   - the sign-in and signup **pages**, which are plain `<form method="post">`
 *     elements with no JavaScript behind them, so they send
 *     `application/x-www-form-urlencoded` and expect a redirect; and
 *   - **API clients** and the test harness, which send JSON and expect JSON.
 *
 * One handler serves both rather than two handlers serving one each, because
 * the interesting logic — the identical refusal, the rate limit, the cookie —
 * must not exist twice. A duplicated sign-in path is exactly where the
 * account-discovery oracle grows back: one of the two copies gets a friendlier
 * error message and nobody notices which.
 *
 * The pages post to the API rather than using a server action so that the
 * forms work with scripting disabled and so that everything here is reachable
 * from the existing request-level test harness.
 */

/** Was this a browser form post, or an API call? */
export type Wants = "redirect" | "json";

export interface Credentials {
  email: string;
  password: string;
  /** Where to land on success: a validated same-site path. */
  next: string;
}

export type CredentialsRead =
  | { ok: true; wants: Wants; credentials: Credentials }
  | { ok: false; wants: Wants };

/**
 * Pull `email`, `password` and `next` out of the body, whichever way it was
 * encoded.
 *
 * Missing or non-string fields come back as empty strings rather than as a
 * distinct error, so each route decides what an empty password means. For
 * signup that is a validation complaint; for sign-in it is a failed attempt
 * like any other, which is the point — "you left the password blank" and "that
 * password is wrong" must not be different answers.
 */
export async function readCredentials(
  request: Request,
): Promise<CredentialsRead> {
  const contentType = request.headers.get("content-type") ?? "";
  const wants: Wants = contentType.includes("form-urlencoded")
    ? "redirect"
    : "json";

  let fields: Record<string, unknown>;
  try {
    if (wants === "redirect") {
      const form = await request.formData();
      fields = Object.fromEntries(form.entries());
    } else {
      const parsed: unknown = await request.json();
      if (typeof parsed !== "object" || parsed === null) {
        return { ok: false, wants };
      }
      fields = parsed as Record<string, unknown>;
    }
  } catch {
    // A body that is neither — truncated JSON, the wrong content type. There is
    // nothing to report back about it that is worth the risk of quoting it.
    return { ok: false, wants };
  }

  return {
    ok: true,
    wants,
    credentials: {
      email: str(fields.email),
      password: str(fields.password),
      next: sameSitePath(str(fields.next)),
    },
  };
}

const str = (value: unknown): string =>
  typeof value === "string" ? value : "";

/** Where a person lands after signing in, when they did not arrive from a page. */
export const DEFAULT_LANDING = "/";

/**
 * Keep `next` on this site.
 *
 * A sign-in form that honours an arbitrary `next` is an open redirect with a
 * session cookie freshly installed in the browser — the most useful kind to a
 * phisher, because the victim really is signed in and the link really did come
 * from us. So the destination must be a relative path and nothing else:
 *
 *   - `//evil.test` is protocol-relative and goes off-site.
 *   - `/\evil.test` and backslashes generally are read as an authority by
 *     browsers that normalise them, which is most of them.
 *   - an absolute URL is refused even when it is same-origin, because allowing
 *     it means parsing and comparing origins, which is where this check
 *     usually goes wrong.
 *
 * Anything that does not pass becomes the default landing page rather than an
 * error. A bad `next` is not the person's fault and not worth a dead end.
 */
export function sameSitePath(to: string): string {
  if (!to.startsWith("/")) return DEFAULT_LANDING;
  if (to.length > 1 && (to[1] === "/" || to[1] === "\\")) return DEFAULT_LANDING;
  if (to.includes("\\")) return DEFAULT_LANDING;
  return to;
}

/**
 * Send the browser somewhere, carrying a `set-cookie` if there is one.
 *
 * 303, not 302: the result of this POST is "go and look at that page", and 303
 * is the status that says so while turning the follow-up into a GET, so a
 * refresh does not re-post the credentials.
 */
export function redirectTo(to: string, cookie?: string): Response {
  const headers = new Headers({ location: to });
  if (cookie) headers.set("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

/**
 * Send the browser back to the form with a flag saying what went wrong.
 *
 * `code` is a short constant — `invalid`, `taken`, `rate_limited` — and
 * deliberately never the submitted values. A redirect URL ends up in browser
 * history and in the server's access log, so putting the email in it would log
 * who tried to sign in and putting the password in it would log the password.
 */
export function redirectToFormError(
  formPath: string,
  code: string,
  next: string,
): Response {
  const query = new URLSearchParams({ error: code });
  if (next !== DEFAULT_LANDING) query.set("next", next);
  return redirectTo(`${formPath}?${query.toString()}`);
}
