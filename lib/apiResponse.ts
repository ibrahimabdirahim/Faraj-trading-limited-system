import { NextResponse } from "next/server";

// proxy.ts (Next.js's middleware) sets Cache-Control: no-store on every response it handles —
// but its own `config.matcher` deliberately excludes `/api/*` (see that file's comment: it only
// needs to gate page navigation, not API calls, and matching every API route too would mean
// re-running the auth-cookie check on top of each route's own getCurrentUser()). That leaves
// every /api/* route with NO Cache-Control header of its own unless it sets one explicitly —
// on a route whose response depends on "today" (a date-range default, "this month", a live
// dashboard total) or on the caller's own session, an intermediate cache keyed by URL alone
// (a CDN, a shared proxy, a misconfigured browser disk cache) could otherwise serve one day's
// or one user's response back on a later day or to a different session
// (2026-09-17 "LIVE server showing incorrect dates" investigation — the leading candidate for a
// response that stays frozen at a past business date days after it should have advanced).
// Use this in place of a bare `NextResponse.json` for any route whose data is time- or
// session-sensitive; a route that only ever serves the same, non-sensitive payload (e.g. static
// reference data) has no reason to opt in.
export function jsonNoStore<T>(data: T, init?: ResponseInit): NextResponse {
  const res = NextResponse.json(data, init);
  res.headers.set("Cache-Control", "no-store, must-revalidate");
  return res;
}
