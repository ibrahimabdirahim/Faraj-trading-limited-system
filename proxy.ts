import { NextResponse, type NextRequest } from "next/server";
import { hstsHeaderValue } from "@/lib/securityHeaders";

// Next.js 16 renamed the "middleware" file convention to "proxy" — this is that file (still
// referred to as "middleware" in Next's own runtime/docs terminology, hence "Proxy (Middleware)"
// in the build output).
//
// Fast, cookie-presence-only check that runs before any page/action — full validation (is the
// session actually valid, is the account active/locked, does the role have permission) still
// happens where it always has, in getCurrentUser()/checkPageAccess() (lib/session.ts,
// lib/permissions.ts). Doing that here too would mean a second database round-trip on every
// single request.
//
// Deliberately one-directional: only protected routes with no cookie at all get redirected to
// /os here. A stale/invalid *but present* cookie on a protected route is intentionally left
// for the page to reject (via getCurrentUser()), not caught here — this proxy has no cheap way
// to tell a valid cookie from a stale one, and if it optimistically redirected "/os away to
// / whenever any cookie is present", a stale cookie would loop forever: proxy bounces /os →
// /, the page finds the cookie invalid and redirects back to /os, proxy bounces it away
// again. The "authenticated users visiting /os land on the dashboard" behavior is instead
// handled by the login page itself (app/os/page.tsx), which already does the full,
// accurate getCurrentUser() check and only redirects when the session is actually valid.
//
// "/" (2026-09-19 "Public Software Landing Page") is the public marketing page — it carries no
// private Faraj Trading data (see app/page.tsx's own header comment) and is deliberately public
// so it's reachable and indexable without a session, same as /os itself.
const SESSION_COOKIE = "faraj_session";
const PUBLIC_PATHS = new Set(["/", "/os"]);

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const hasSessionCookie = !!request.cookies.get(SESSION_COOKIE)?.value;
  const isPublicPath = PUBLIC_PATHS.has(pathname);

  let response: NextResponse;
  if (!isPublicPath && !hasSessionCookie) {
    // Built from x-forwarded-host/x-forwarded-proto explicitly, not request.url/request.nextUrl
    // — verified those do NOT pick up forwarded headers on their own here, so behind a reverse
    // proxy (e.g. Render) they resolve to the proxy's internal host/port instead of the public
    // one, sending the browser to an unreachable "localhost:<internal-port>/os" (this was a
    // real, confirmed bug — see app/api/logout/route.ts's comment for the same issue found via
    // the logout flow).
    const proto = request.headers.get("x-forwarded-proto") ?? request.nextUrl.protocol.replace(":", "");
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? request.nextUrl.host;
    response = NextResponse.redirect(`${proto}://${host}/os`);
  } else {
    response = NextResponse.next();
  }

  // Every response that reaches here is either the login page or an authenticated page —
  // neither should ever be served from the browser's back/forward cache, so logging out (or a
  // session expiring) can't be silently undone by pressing Back.
  response.headers.set("Cache-Control", "no-store, must-revalidate");
  // HSTS only on responses that were themselves served over HTTPS — see lib/securityHeaders.ts.
  const hsts = hstsHeaderValue(request.headers.get("x-forwarded-proto") ?? request.nextUrl.protocol.replace(":", ""));
  if (hsts) response.headers.set("Strict-Transport-Security", hsts);
  return response;
}

export const config = {
  // sw.js (2026-09-24 maintenance audit): the service worker script must be reachable without a
  // session — the browser fetches it on the login page too, and a 307 to /os made registration
  // fail there with a MIME error. It is a static, public, non-sensitive file (see public/sw.js).
  matcher: ["/((?!api|_next/static|_next/image|favicon.ico|sw\\.js|.*\\.(?:png|jpg|jpeg|gif|svg|ico|webp|webmanifest)$).*)"],
};
