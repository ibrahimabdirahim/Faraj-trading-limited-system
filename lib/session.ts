import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { randomBytes } from "crypto";
import { prisma } from "./db";
import { IDLE_LOGOUT_MS } from "./idleTimeout";

const COOKIE = "faraj_session";
const REMEMBER_MAX_AGE = 60 * 60 * 24 * 30; // 30 days, when "remember me" is checked
// The DB record's hard cap is 30 days regardless of "remember me" — the cookie itself is what
// differs (see createSession); idle-timeout and explicit logout are the real day-to-day controls.
const HARD_EXPIRY = 60 * 60 * 24 * 30;
// getCurrentUser() bumps lastActivityAt on every call to track idle time — but a single page
// load can call it many times (layout, page, every server action's requirePermission). Only
// actually writing when it's gone stale by more than this keeps idle-timeout accuracy well
// within the 4-minute warning / 5-minute logout granularity while skipping most of the writes.
const ACTIVITY_WRITE_THROTTLE_MS = 60 * 1000;

export async function createSession(userId: string, remember = true) {
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + HARD_EXPIRY * 1000);
  await prisma.session.create({ data: { token, userId, expiresAt } });
  const jar = await cookies();
  jar.set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    // This app is served over plain HTTP (no TLS/reverse-proxy in front of it) — a `Secure`
    // flag here would make browsers silently refuse to store the cookie on anything but an
    // https:// origin (or exactly "localhost" in some browsers), which breaks login entirely
    // when accessed via a LAN IP or any other hostname.
    secure: false,
    // Omitting maxAge makes it a browser-session cookie (cleared on browser close) when "remember me" is off.
    ...(remember ? { maxAge: REMEMBER_MAX_AGE } : {}),
    path: "/",
  });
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
  if (!session || session.expiresAt < new Date()) return null;

  const idleFor = Date.now() - session.lastActivityAt.getTime();
  if (idleFor > IDLE_LOGOUT_MS) {
    await prisma.session.delete({ where: { token } });
    jar.delete(COOKIE);
    return null;
  }

  // A lock or deactivation must take effect immediately, even against a session that was
  // already open when it happened — checked here, once, so every caller of getCurrentUser()
  // (every page, every server action, every API route) gets this for free, instead of each
  // one having to remember to re-check active/locked itself. Several call sites previously
  // didn't (e.g. /api/products, /api/search, touchSession), which meant a locked-out user
  // could keep using those until their session separately expired.
  if (!session.user.active || session.user.locked) {
    await prisma.session.delete({ where: { token } });
    jar.delete(COOKIE);
    return null;
  }

  if (idleFor > ACTIVITY_WRITE_THROTTLE_MS) {
    await prisma.session.update({ where: { token }, data: { lastActivityAt: new Date() } });
  }
  return session.user;
});

export async function destroySession() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) {
    await prisma.session.deleteMany({ where: { token } });
    jar.delete(COOKIE);
  }
}
