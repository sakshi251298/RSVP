import { NextResponse } from "next/server";

/**
 * Headers for the pages whose URL *is* the credential.
 *
 * An invitation link carries its token in the path. That is the design — a
 * guest with no account clicks a link and is in — and it means the URL must
 * never travel anywhere the guest did not intend:
 *
 *   - `Referrer-Policy: no-referrer` stops the browser putting the URL in the
 *     `Referer` header of every outbound click and every subresource it
 *     fetches. The pages already declare this with `<meta name="referrer">`;
 *     the header is what a browser applies before the document is parsed, and
 *     a meta tag is not read by anything fetching a subresource early.
 *   - `X-Robots-Tag: noindex, nofollow` keeps a leaked link out of search
 *     results if one ever reaches a crawler.
 *   - `Cache-Control: no-store` keeps a page addressed by a credential out of
 *     shared caches and off disk on a shared machine.
 *
 * Deliberately narrow: only the private page trees. The API already answers
 * with its own headers and is not navigated to.
 *
 * `/admin` is in the matcher for the reason `/host` is, which is not the token
 * reason: the account directory is a page listing named people and their email
 * addresses, so it must not rest in a shared cache, stay on the disk of a
 * shared machine, reach a crawler, or announce where it was opened from.
 *
 * `/reset-password` is in it for the original reason, and more sharply than
 * `/invite` is: that URL carries the token that *sets a password*. A `Referer`
 * on the first outbound click, a crawler reaching a pasted link, or a cache
 * entry left behind on a library machine each hand over the whole account. The
 * request form at `/reset-password` has no token in its path and is covered
 * anyway — it costs nothing, and a page about somebody's password has no
 * business in a shared cache either.
 */
export function middleware(_request: Request): NextResponse {
  const response = NextResponse.next();
  response.headers.set("referrer-policy", "no-referrer");
  response.headers.set("x-robots-tag", "noindex, nofollow");
  response.headers.set("cache-control", "no-store, max-age=0");
  // Cheap, and this is the hardening ticket: a page that is never framed.
  response.headers.set("x-frame-options", "DENY");
  response.headers.set("x-content-type-options", "nosniff");
  return response;
}

export const config = {
  matcher: [
    "/invite/:path*",
    "/host/:path*",
    "/admin/:path*",
    "/reset-password/:path*",
  ],
};
