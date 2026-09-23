// Shared idle-timeout constants — no "server-only", safe to import from the client-side
// IdleTimeoutMonitor as well as from lib/session.ts's server-side enforcement. THE one canonical
// session-lifetime configuration for the whole app — client warning countdown, server-side
// getCurrentUser() enforcement (lib/session.ts's evaluateSessionValidity), and touchSession() all
// read these two constants, never a separate hardcoded number.
//
// 2026-09-23 "Extend login session timeout to 1 hour": this is a SLIDING/INACTIVITY timeout, not
// an absolute one — any authenticated activity (touchSession(), or simply getCurrentUser() being
// called by a page/action) resets the idle clock via Session.lastActivityAt, so an active user
// never hits this. It is a real hour of INACTIVITY that ends the session, not a maximum session
// age. This is a distinct, longer-standing concern from Session.expiresAt (lib/session.ts's
// HARD_EXPIRY, 30 days) — the hard absolute cap on how long a session can exist AT ALL regardless
// of activity — which this change does not touch.
export const IDLE_WARNING_MS = 59 * 60 * 1000; // show the warning after 59 minutes idle
export const IDLE_LOGOUT_MS = 60 * 60 * 1000; // force logout after 60 minutes idle (1 hour)
