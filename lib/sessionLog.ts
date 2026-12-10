// Writes the session history (UserSessionLog). Every function is best-effort: authentication never depends on it, so a failure
// (including the table not existing yet) is logged and swallowed. The token is never stored, only its SHA-256.
import { createHash } from "crypto";
import { prisma } from "./db";
import { isLapsed, lastKnownAt } from "./usageConfig";

export const sessionRefOf = (token: string): string => createHash("sha256").update(token).digest("hex");

async function bestEffort(what: string, write: () => Promise<unknown>): Promise<void> {
  try { await write(); } catch (err) { console.error(`session log: ${what} failed (${err instanceof Error ? err.name : "unknown error"})`); }
}

export async function startSessionLog(token: string, userId: string, userAgent: string, now = new Date()): Promise<void> {
  await bestEffort("start", () => prisma.userSessionLog.create({ data: { sessionRef: sessionRefOf(token), userId, userAgent: userAgent.slice(0, 300), loginAt: now, lastSeenAt: now, lastActivityAt: now } }));
}

// A heartbeat from a VALID session. `active` = the user really did something since the previous beat. A session that was already open
// when tracking began gets its row now, with its real sign-in time.
export async function recordHeartbeat(session: { token: string; userId: string; createdAt: Date }, active: boolean, userAgent: string, now = new Date()): Promise<void> {
  const sessionRef = sessionRefOf(session.token);
  await bestEffort("heartbeat", () => prisma.userSessionLog.upsert({
    where: { sessionRef },
    create: { sessionRef, userId: session.userId, userAgent: userAgent.slice(0, 300), loginAt: session.createdAt, lastSeenAt: now, lastActivityAt: now },
    update: { lastSeenAt: now, ...(active ? { lastActivityAt: now } : {}) },
  }));
}

type Open = { id: string; loginAt: Date; lastSeenAt: Date; lastActivityAt: Date; endedAt: Date | null };
// A session that had already gone quiet ended when we last heard from it, not at the moment somebody noticed.
const close = (row: Open, reason: string, now: Date) => {
  const lapsed = reason === "idle" || reason === "expired" || isLapsed(row, now);
  return prisma.userSessionLog.update({ where: { id: row.id }, data: { endedAt: lapsed ? lastKnownAt(row) : now, endReason: lapsed && reason !== "idle" ? "expired" : reason } });
};

export async function endSessionLog(token: string, reason: string, now = new Date()): Promise<void> {
  await bestEffort("end", async () => {
    const row = await prisma.userSessionLog.findUnique({ where: { sessionRef: sessionRefOf(token) } });
    if (row && !row.endedAt) await close(row, reason, now);
  });
}

// Every session of a user was revoked (locked, deactivated, password changed by an administrator).
export async function endUserSessionLogs(userId: string, now = new Date()): Promise<void> {
  await bestEffort("revoke", async () => {
    for (const row of await prisma.userSessionLog.findMany({ where: { userId, endedAt: null } })) await close(row, "revoked", now);
  });
}
