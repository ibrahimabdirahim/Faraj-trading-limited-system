import "server-only";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { randomBytes } from "crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { IDLE_LOGOUT_MS } from "./idleTimeout";
import { startSessionLog, endSessionLog } from "./sessionLog";

const COOKIE = "faraj_session";
const REMEMBER_MAX_AGE = 60 * 60 * 24 * 30; // 30 days, when "remember me" is checked
// The DB record's hard cap is 30 days regardless of "remember me" — the cookie itself is what
// differs (see createSession); idle-timeout and explicit logout are the real day-to-day controls.
const HARD_EXPIRY = 60 * 60 * 24 * 30;
// getCurrentUser() bumps lastActivityAt on every call to track idle time — but a single page
// load can call it many times (layout, page, every server action's requirePermission). Only
// actually writing when it's gone stale by more than this keeps idle-timeout accuracy well
// within the 59-minute warning / 60-minute logout granularity (lib/idleTimeout.ts) while
// skipping most of the writes.
const ACTIVITY_WRITE_THROTTLE_MS = 60 * 1000;

// Next.js only allows cookies() to be mutated from a Server Action, Route Handler, or
// Middleware — not from a plain page's Server Component render. getCurrentUser() is called
// from all of those contexts (every layout, every page, every action), so its cookie-clearing
// (on idle-expiry/lock/deactivate) can't unconditionally call jar.delete() — that throws
// "Cookies can only be modified in a Server Action or Route Handler" when called from a plain
// page render. The database-side invalidation (the session row is deleted first, separately)
// is what actually matters for security; a stale cookie left behind in that context is
// harmless — the very next request finds no matching row and is rejected anyway.
async function clearSessionCookie(jar: Awaited<ReturnType<typeof cookies>>) {
  try {
    jar.delete(COOKIE);
  } catch {
    // See above — not fatal, just means we're in a page-render context that can't do this.
  }
}

export async function createSession(userId: string, remember = true) {
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + HARD_EXPIRY * 1000);
  await prisma.session.create({ data: { token, userId, expiresAt } });
  await startSessionLog(token, userId, (await headers()).get("user-agent") ?? "");
  const jar = await cookies();
  // NODE_ENV alone is NOT a reliable signal for this — this app is also run in production mode
  // (`next start`) directly on a LAN/local box over plain HTTP for testing, not only behind
  // Render's TLS-terminating proxy. Marking the cookie Secure in that case makes the browser
  // silently refuse to store it at all: the database-side login still succeeds (password check,
  // session row, LoginAttempt record all correct), but the browser is never actually signed in,
  // so every next request looks unauthenticated and bounces back to /os — indistinguishable
  // from login being completely broken. x-forwarded-proto reflects the scheme the *browser*
  // actually used (set by Render's proxy; see app/api/logout/route.ts for the same header used
  // the same way), so this follows the real request instead of guessing from the environment.
  const proto = (await headers()).get("x-forwarded-proto") ?? "http";
  jar.set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: proto === "https",
    // Omitting maxAge makes it a browser-session cookie (cleared on browser close) when "remember me" is off.
    ...(remember ? { maxAge: REMEMBER_MAX_AGE } : {}),
    path: "/",
  });
}

export type SessionInvalidReason = "expired" | "idle" | "locked";
export type SessionValidity = { ok: true } | { ok: false; reason: SessionInvalidReason };

// THE actual "is this session still good" decision — a plain, pure function (no cookies, no
// database write) so it's directly unit-testable against fabricated timestamps instead of only
// being re-implemented in a test or requiring a real hour of wall-clock time to exercise. Checked
// in this exact order by getCurrentUser() below, unchanged from before this function was
// extracted: hard absolute expiry first (Session.expiresAt — a real cap regardless of activity,
// see HARD_EXPIRY's own comment), then the sliding idle timeout (IDLE_LOGOUT_MS,
// lib/idleTimeout.ts — the "1 hour of inactivity" the login session is supposed to allow), then
// account lock/deactivation (must win even against a session that was already open when it
// happened). An idle session is never "refreshed back to life" by this check alone — it only
// ever reports true/false against the CURRENT lastActivityAt; only real, fresh activity (which
// updates lastActivityAt in the database, see below) can keep a session alive.
export function evaluateSessionValidity(
  session: { expiresAt: Date; lastActivityAt: Date; user: { active: boolean; locked: boolean } },
  now: Date,
): SessionValidity {
  if (session.expiresAt < now) return { ok: false, reason: "expired" };
  const idleFor = now.getTime() - session.lastActivityAt.getTime();
  if (idleFor > IDLE_LOGOUT_MS) return { ok: false, reason: "idle" };
  if (!session.user.active || session.user.locked) return { ok: false, reason: "locked" };
  return { ok: true };
}

// Memoized per request (React's cache()) — the layout, the page, and every server action on
// the same request each call this, and without memoization every one of them would re-run the
// session+user+role query (and the activity-timestamp write below) from scratch.
export const getCurrentUser = cache(async () => {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (!token) return null;
  const session = await prisma.session.findUnique({
    where: { token },
    include: { user: { include: { roleRef: true } } },
  });
  // No matching row (already deleted/never existed) — dead token. Clearing the cookie here (not
  // just in the invalid-session branch below) matters a lot once proxy.ts is in the picture: it
  // fast-paths on cookie *presence* alone, so a stale cookie left behind here would otherwise
  // make every request look "authenticated" to the proxy while every page keeps redirecting to
  // /os — a loop.
  if (!session) {
    await clearSessionCookie(jar);
    return null;
  }

  const now = new Date();
  const validity = evaluateSessionValidity(session, now);
  // Whether it's a hard expiry, the 1-hour idle timeout, or a lock/deactivation that landed
  // while the session was open — every case is a dead session: delete the row (so it can never
  // be resurrected by a later request replaying the same cookie) and clear the cookie. Several
  // call sites previously didn't re-check active/locked themselves (e.g. /api/products,
  // /api/search, touchSession), which meant a locked-out user could keep using those until their
  // session separately expired — checking it here, once, covers every caller for free.
  if (!validity.ok) await endSessionLog(token, validity.reason); // usage history only; never blocks the rejection below
  if (!validity.ok) {
    await prisma.session.delete({ where: { token } });
    await clearSessionCookie(jar);
    return null;
  }

  const idleFor = now.getTime() - session.lastActivityAt.getTime();
  if (idleFor > ACTIVITY_WRITE_THROTTLE_MS) {
    await prisma.session.update({ where: { token }, data: { lastActivityAt: now } });
  }
  return session.user;
});

export async function destroySession(reason: "logout" | "idle" | "expired" = "logout") {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  // Clear the cookie first — that's what actually logs the browser out, and doesn't depend on
  // the database being reachable. The DB delete below is best-effort cleanup: if the database
  // is unreachable, the user is still signed out locally, which is what matters; the orphaned
  // row (if any) expires on its own.
  await clearSessionCookie(jar);
  if (token) {
    try {
      await prisma.session.deleteMany({ where: { token } });
      await endSessionLog(token, reason);
    } catch {
      // See above — swallow, the cookie is already gone.
    }
  }
}

// Prisma's connection-family errors — the database is unreachable, refused the connection,
// timed out, or ran out of connections to hand out, as opposed to a normal query failing for an
// application reason. Distinguished from other errors because these are the ones where "sign
// the user out and send them to a safe, reachable page" (or, on the login path, "ask the user to
// try again in a moment") makes sense — the alternative is a raw, unrecoverable crash landing on
// app/error.tsx's generic boundary, which is exactly what happened before PrismaClientUnknownRequestError
// and P2037 were added here: right after a successful login, the very next request
// ((app)/layout.tsx) fires several concurrent Prisma queries (getCurrentUser, getEffectivePermissions,
// settings, branches, unread count) on top of the ones login() itself just ran — under real
// concurrent load (several people logging in/navigating around the same time) that burst can
// transiently exceed the connection pool or the database's own connection ceiling, and Prisma
// doesn't always surface that as one of the known P-codes below.
export function isDatabaseConnectionError(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientInitializationError) return true;
  if (err instanceof Prisma.PrismaClientRustPanicError) return true;
  // Thrown when the query engine returns something the client can't parse into a known error
  // code — in practice this is almost always a raw connection-level failure mid-query (e.g. the
  // socket was reset), not an application/query-shape bug (those surface as
  // PrismaClientValidationError instead, which is deliberately NOT included here).
  if (err instanceof Prisma.PrismaClientUnknownRequestError) return true;
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    // P1001 can't reach server, P1002 timed out, P1008 operation timed out, P1009 database
    // exists but unreachable state, P1010 access denied, P1017 server closed the connection,
    // P2024 timed out fetching a connection from this app's own Prisma pool (fires when
    // Postgres stops responding but the TCP socket is still open), P2037 the database itself
    // rejected a new connection because its own max_connections ceiling was hit (a distinct
    // condition from P2024 — that one is this app's pool running out, this one is the database
    // server's own global limit, which other services/connections sharing that database can
    // also trigger).
    return ["P1001", "P1002", "P1008", "P1009", "P1010", "P1017", "P2024", "P2037"].includes(err.code);
  }
  return false;
}
