/**
 * Response helpers. Route handlers return plain `Response` objects so the same
 * handler works under Next and under a bare `Request` in tests; nothing here
 * depends on `NextResponse`.
 */
export function json(body: unknown, status = 200): Response {
  return Response.json(body as object, { status });
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}

export function error(
  status: number,
  code: string,
  message: string,
  details?: unknown,
): Response {
  const body: ApiErrorBody = { error: { code, message, ...(details ? { details } : {}) } };
  return Response.json(body, { status });
}

export const unauthorized = () =>
  error(401, "UNAUTHORIZED", "Authentication required.");

export const forbidden = () =>
  error(403, "FORBIDDEN", "You do not have access to this resource.");

export const notFound = (what = "Resource") =>
  error(404, "NOT_FOUND", `${what} not found.`);
