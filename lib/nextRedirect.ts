// Next.js's redirect() (called by several Server Actions — most directly login()/logout() in
// app/login/actions.ts and app/actions.ts, and indirectly by every action gated through
// requirePermission()/requireUser()/checkPageAccess() in lib/permissions.ts and app/actions.ts,
// which redirect("/login") if the caller's session has expired) works by THROWING a special
// error whose `digest` starts with "NEXT_REDIRECT" — Next's router intercepts that throw
// elsewhere to perform the actual navigation. That throw crosses the Server Action boundary
// back into whichever client component awaited the call, so a plain try/catch there would
// otherwise treat the redirect as an application error. Every client-side catch block around a
// Server Action call must check this FIRST and re-throw (never swallow) — swallowing it would
// both show a bogus "something went wrong" error and silently break the intended navigation.
export function isNextRedirectError(err: unknown): boolean {
  return !!err && typeof err === "object" && "digest" in err && typeof (err as { digest?: unknown }).digest === "string" && (err as { digest: string }).digest.startsWith("NEXT_REDIRECT");
}

// Thrown by Next's client router when a Server Action call reaches a server that doesn't
// recognize the action ID — the browser tab loaded its JS bundle from a build that's now stale
// (a newer build has since been deployed/restarted, minting new action IDs), and this exact
// action can never succeed no matter how many times the user retries, since the same stale
// bundle keeps sending the same outdated ID. `unstable_isUnrecognizedActionError` is Next.js's
// own public, documented check for this (next/navigation) — its own doc comment recommends the
// same remedy used here: reload the page rather than surface a generic "something went wrong".
export { unstable_isUnrecognizedActionError as isStaleActionError } from "next/navigation";

// The one correct response to a stale-action error — a fresh page load fetches the current
// build's JS, whose action IDs match the running server, permanently resolving the mismatch for
// this tab. Never `throw`/re-surface this as an application error: no amount of retrying the
// same action from the same stale bundle would ever succeed.
export function reloadForStaleAction(): void {
  window.location.reload();
}
