/**
 * The one way tests reach the application: build a real `Request`, hand it to a
 * real route handler export, get a real `Response` back.
 *
 * There is no HTTP server in the loop, but nothing is faked either — the handler,
 * validation, the session lookup, Drizzle and the database constraints all run.
 * Keep every test on this helper so request shapes stay identical across tickets.
 */
export type RouteHandler<P extends Record<string, string>> = (
  request: Request,
  context: { params: Promise<P> },
) => Promise<Response> | Response;

export interface CallOptions<P extends Record<string, string>> {
  url?: string;
  method?: string;
  headers?: Record<string, string>;
  /** Serialised as a JSON body with the matching content-type. */
  json?: unknown;
  /** Route segment values, e.g. { token: "abc" }. */
  params?: P;
  /** Sent as `Authorization: Bearer <token>`. */
  token?: string;
  /** Sent as `x-forwarded-for`; give tests their own IP so rate limits do not bleed. */
  ip?: string;
  /**
   * A raw body, sent exactly as given with no content-type added. For the
   * sign-in and signup pages, which are plain HTML forms and so post
   * `application/x-www-form-urlencoded` — set that header alongside it.
   */
  body?: string;
}

const ORIGIN = "http://localhost:3000";

export function buildRequest<P extends Record<string, string>>(
  options: CallOptions<P> = {},
): Request {
  const headers = new Headers(options.headers);
  if (options.token) headers.set("authorization", `Bearer ${options.token}`);
  if (options.ip) headers.set("x-forwarded-for", options.ip);

  let body: string | undefined = options.body;
  if (options.json !== undefined) {
    body = JSON.stringify(options.json);
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
  }

  const url = new URL(options.url ?? "/", ORIGIN).toString();
  return new Request(url, {
    method: options.method ?? (body ? "POST" : "GET"),
    headers,
    body,
  });
}

export async function callRoute<P extends Record<string, string>>(
  handler: RouteHandler<P>,
  options: CallOptions<P> = {},
): Promise<Response> {
  return handler(buildRequest(options), {
    // Next 15 passes dynamic params as a Promise; handlers must await them.
    params: Promise.resolve((options.params ?? {}) as P),
  });
}

/** `callRoute` plus the parsed JSON body, which is what most assertions want. */
export async function callJson<P extends Record<string, string>>(
  handler: RouteHandler<P>,
  options: CallOptions<P> = {},
): Promise<{ status: number; body: any }> {
  const response = await callRoute(handler, options);
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
  };
}
