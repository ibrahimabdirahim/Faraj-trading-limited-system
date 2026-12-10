// Usage and security statistics (2026-12-10), read-only. Sources: LoginAttempt (every sign-in attempt), AuditLog (every recorded
// action) and UserSessionLog (sessions, from the day tracking began). Callers check permission; nothing here writes.
//
// Definitions:
//   Login         = a successful LoginAttempt.
//   Active user   = a user with at least one successful login in the period.
//   Action        = an AuditLog row with a user, other than signing in or out. Page views and refreshes are never recorded.
//   Branch        = the branch recorded ON the action (AuditLog.branchName). Logins and sessions carry no branch.
//   Role          = actions: the role recorded on the action; users, logins and sessions: the user's current role.
//   Avg session   = mean length of finished sessions that started in the period (see sessionDurationMs). Running ones are excluded.
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { startOfDayInZone, endOfDayInZone, businessDateOfInstant } from "./timezone";
import { NON_WORK_ACTIONS, ONLINE_WINDOW_MS, RECENT_WINDOW_MS, addDaysText, average, presenceOf, sessionDurationMs, isInactive, type Presence, type UsageRange } from "./usageConfig";

const WORK = { userId: { not: null }, action: { notIn: NON_WORK_ACTIONS } } satisfies Prisma.AuditLogWhereInput;
const between = (range: { from: string; to: string }, tz: string) => ({ gte: startOfDayInZone(range.from, tz), lte: endOfDayInZone(range.to, tz) });
const latest = (...dates: (Date | null | undefined)[]): Date | null => dates.reduce<Date | null>((best, d) => (d && (!best || d > best) ? d : best), null);

export type UserPresence = { presence: Presence; lastActivityAt: Date | null; openSessions: number };

// Online status and last activity for every user. Last activity = the latest of: last sign-in, last real input in any session, last recorded action.
export async function getPresence(now = new Date()): Promise<Map<string, UserPresence>> {
  const [users, open, seen, acted] = await Promise.all([
    prisma.user.findMany({ select: { id: true, active: true, locked: true, lastLoginAt: true } }),
    prisma.userSessionLog.findMany({ where: { endedAt: null, lastSeenAt: { gte: new Date(now.getTime() - Math.max(ONLINE_WINDOW_MS, RECENT_WINDOW_MS)) } } }),
    prisma.userSessionLog.groupBy({ by: ["userId"], _max: { lastActivityAt: true } }),
    prisma.auditLog.groupBy({ by: ["userId"], where: { userId: { not: null } }, _max: { createdAt: true } }),
  ]);
  const seenBy = new Map(seen.map((s) => [s.userId, s._max.lastActivityAt]));
  const actedBy = new Map(acted.map((a) => [a.userId, a._max.createdAt]));
  const openBy = new Map<string, typeof open>();
  for (const s of open) openBy.set(s.userId, [...(openBy.get(s.userId) ?? []), s]);
  return new Map(users.map((u) => {
    const sessions = openBy.get(u.id) ?? [];
    const lastActivityAt = latest(u.lastLoginAt, seenBy.get(u.id), actedBy.get(u.id));
    return [u.id, { presence: presenceOf(sessions, lastActivityAt, u.active && !u.locked, now), lastActivityAt, openSessions: sessions.filter((s) => now.getTime() - s.lastSeenAt.getTime() <= ONLINE_WINDOW_MS).length }];
  }));
}

export type UserUsage = {
  id: string; name: string; role: string; branch: string; actions: number; logins: number; failedLogins: number;
  lastActiveAt: Date | null; lastLoginAt: Date | null; avgSessionMs: number | null; sessions: number;
};
export type BranchUsage = { branch: string; assignedUsers: number | null; activeUsers: number; actions: number };
export type RoleUsage = { role: string; users: number; activeUsers: number; logins: number; actions: number; avgSessionMs: number | null };
export type DayUsage = { day: string; logins: number; activeUsers: number; actions: number; avgSessionMinutes: number | null };

export type UsageDashboard = {
  cards: { totalUsers: number; online: number; activeToday: number; loginsToday: number; actionsToday: number; inactive: number; inactiveDays: number };
  users: UserUsage[]; branches: BranchUsage[]; roles: RoleUsage[]; days: DayUsage[]; hours: { hour: number; actions: number }[];
  trackingSince: Date | null; today: string;
};

const MAX_CHART_DAYS = 366;

export async function getUsageDashboard(range: UsageRange, tz: string, inactiveDays: number, now = new Date()): Promise<UsageDashboard> {
  const today = businessDateOfInstant(now, tz);
  const todayWindow = between({ from: today, to: today }, tz);
  const period = between(range, tz);
  // Bounds as UTC wall-clock text, so the comparison with the (UTC) timestamp columns does not depend on the database session's timezone.
  const lo = Prisma.sql`(${period.gte.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  const hi = Prisma.sql`(${period.lte.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  const local = Prisma.sql`(("createdAt" AT TIME ZONE 'UTC') AT TIME ZONE ${tz})`;

  const [
    presence, users, roleRows, branchRows, assignments,
    todayLoginUsers, loginsToday, actionsToday,
    actionsByUser, loginsByUser, actionsByBranch, actionsByRole, sessions,
    loginDays, actionDays, hourRows, firstSession,
  ] = await Promise.all([
    getPresence(now),
    prisma.user.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, active: true, allBranches: true, lastLoginAt: true, roleRef: { select: { name: true } }, branches: { select: { branch: { select: { name: true } } } } } }),
    prisma.role.findMany({ orderBy: { createdAt: "asc" }, select: { name: true } }),
    prisma.branch.findMany({ where: { type: "branch", active: true }, orderBy: { sortOrder: "asc" }, select: { name: true } }),
    prisma.userBranch.findMany({ select: { branch: { select: { name: true } } } }),
    prisma.loginAttempt.groupBy({ by: ["userId"], where: { success: true, userId: { not: null }, createdAt: todayWindow } }),
    prisma.loginAttempt.count({ where: { success: true, createdAt: todayWindow } }),
    prisma.auditLog.count({ where: { ...WORK, createdAt: todayWindow } }),
    prisma.auditLog.groupBy({ by: ["userId"], where: { ...WORK, createdAt: period }, _count: { _all: true } }),
    prisma.loginAttempt.groupBy({ by: ["userId", "success"], where: { userId: { not: null }, createdAt: period }, _count: { _all: true } }),
    prisma.auditLog.groupBy({ by: ["branchName", "userId"], where: { ...WORK, createdAt: period }, _count: { _all: true } }),
    prisma.auditLog.groupBy({ by: ["role"], where: { ...WORK, createdAt: period }, _count: { _all: true } }),
    prisma.userSessionLog.findMany({ where: { loginAt: period }, select: { userId: true, loginAt: true, lastSeenAt: true, lastActivityAt: true, endedAt: true } }),
    prisma.$queryRaw<{ day: string; logins: number; users: number }[]>`SELECT to_char(${local}, 'YYYY-MM-DD') AS day, count(*)::int AS logins, count(DISTINCT "userId")::int AS users FROM "LoginAttempt" WHERE success AND "createdAt" >= ${lo} AND "createdAt" <= ${hi} GROUP BY 1`,
    prisma.$queryRaw<{ day: string; actions: number }[]>`SELECT to_char(${local}, 'YYYY-MM-DD') AS day, count(*)::int AS actions FROM "AuditLog" WHERE "userId" IS NOT NULL AND action NOT IN (${Prisma.join(NON_WORK_ACTIONS)}) AND "createdAt" >= ${lo} AND "createdAt" <= ${hi} GROUP BY 1`,
    prisma.$queryRaw<{ hour: number; actions: number }[]>`SELECT extract(hour FROM ${local})::int AS hour, count(*)::int AS actions FROM "AuditLog" WHERE "userId" IS NOT NULL AND action NOT IN (${Prisma.join(NON_WORK_ACTIONS)}) AND "createdAt" >= ${lo} AND "createdAt" <= ${hi} GROUP BY 1`,
    prisma.userSessionLog.findFirst({ orderBy: { loginAt: "asc" }, select: { loginAt: true } }),
  ]);

  const durationsByUser = new Map<string, number[]>(), durationsByDay = new Map<string, number[]>(), sessionCount = new Map<string, number>();
  for (const s of sessions) {
    sessionCount.set(s.userId, (sessionCount.get(s.userId) ?? 0) + 1);
    const ms = sessionDurationMs(s, now);
    if (ms === null) continue;
    durationsByUser.set(s.userId, [...(durationsByUser.get(s.userId) ?? []), ms]);
    const day = businessDateOfInstant(s.loginAt, tz);
    durationsByDay.set(day, [...(durationsByDay.get(day) ?? []), ms]);
  }
  const actionCount = new Map(actionsByUser.map((a) => [a.userId, a._count._all]));
  const loginCount = (userId: string, success: boolean) => loginsByUser.find((l) => l.userId === userId && l.success === success)?._count._all ?? 0;

  const userUsage: UserUsage[] = users.map((u) => ({
    id: u.id, name: u.name, role: u.roleRef.name,
    branch: u.allBranches ? "All Branches" : u.branches.map((b) => b.branch.name).join(", ") || "—",
    actions: actionCount.get(u.id) ?? 0, logins: loginCount(u.id, true), failedLogins: loginCount(u.id, false),
    lastActiveAt: presence.get(u.id)?.lastActivityAt ?? null, lastLoginAt: u.lastLoginAt,
    avgSessionMs: average(durationsByUser.get(u.id) ?? []), sessions: sessionCount.get(u.id) ?? 0,
  }));

  // Enabled accounts with no sign-in, input or recorded action within the chosen number of days.
  const inactive = users.filter((u) => u.active && isInactive(presence.get(u.id)?.lastActivityAt ?? null, inactiveDays, now)).length;

  const NO_BRANCH = "No branch recorded";
  const branchNames = [...new Set([...branchRows.map((b) => b.name), ...actionsByBranch.map((a) => a.branchName || NO_BRANCH)])];
  const branches: BranchUsage[] = branchNames.map((name) => {
    const rows = actionsByBranch.filter((a) => (a.branchName || NO_BRANCH) === name);
    return { branch: name, assignedUsers: name === NO_BRANCH ? null : assignments.filter((a) => a.branch.name === name).length, activeUsers: new Set(rows.map((r) => r.userId)).size, actions: rows.reduce((n, r) => n + r._count._all, 0) };
  }).sort((a, b) => b.actions - a.actions || a.branch.localeCompare(b.branch));

  const roles: RoleUsage[] = roleRows.map(({ name }) => {
    const members = userUsage.filter((u) => u.role === name);
    return {
      role: name, users: members.length, activeUsers: members.filter((u) => u.logins > 0).length, logins: members.reduce((n, u) => n + u.logins, 0),
      actions: actionsByRole.find((a) => a.role === name)?._count._all ?? 0,
      avgSessionMs: average(members.flatMap((u) => durationsByUser.get(u.id) ?? [])),
    };
  });

  const days: DayUsage[] = [];
  for (let day = range.from; day <= range.to && days.length < MAX_CHART_DAYS; day = addDaysText(day, 1)) {
    const l = loginDays.find((x) => x.day === day), avg = average(durationsByDay.get(day) ?? []);
    days.push({ day, logins: l?.logins ?? 0, activeUsers: l?.users ?? 0, actions: actionDays.find((x) => x.day === day)?.actions ?? 0, avgSessionMinutes: avg === null ? null : Math.round(avg / 6000) / 10 });
  }

  return {
    cards: { totalUsers: users.length, online: [...presence.values()].filter((p) => p.presence === "online").length, activeToday: todayLoginUsers.length, loginsToday, actionsToday, inactive, inactiveDays },
    users: userUsage, branches, roles, days,
    hours: Array.from({ length: 24 }, (_, hour) => ({ hour, actions: hourRows.find((h) => h.hour === hour)?.actions ?? 0 })),
    trackingSince: firstSession?.loginAt ?? null, today,
  };
}

// ── Security activity ────────────────────────────────────────────────────────────────────────────────────────────────
export const SECURITY_TYPES = ["Failed login", "Account locked", "Account unlocked", "Account activated", "Account deactivated", "Password reset", "Permission change", "Role change", "Session ended by system"] as const;
export type SecurityType = (typeof SECURITY_TYPES)[number];
export type SecurityEvent = { id: string; at: Date; type: SecurityType; userId: string | null; user: string; by: string; detail: string };

const FAILURE_TEXT: Record<string, string> = { no_such_user: "No account with that name", locked: "Account is locked", inactive: "Account is inactive", bad_password: "Wrong password", bad_password_locked: "Wrong password — account locked after repeated failures" };
// What was typed for an account that does not exist could be anything, including a password: show only its start.
export const maskIdentifier = (v: string): string => (v.length <= 3 ? "***" : `${v.slice(0, 3)}***`);
const SECURITY_ACTIONS: Record<string, SecurityType> = { lock: "Account locked", unlock: "Account unlocked", activate: "Account activated", deactivate: "Account deactivated", "reset-password": "Password reset", "set-password": "Password reset", "change-password": "Password reset" };
const SECURITY_CAP = 2000;
export const REPEATED_FAILURES = 3;

export async function getSecurityActivity(range: { from: string; to: string }, tz: string): Promise<{ events: SecurityEvent[]; repeated: { account: string; attempts: number; lastAt: Date }[]; locked: { id: string; name: string; lockedAt: Date | null; reason: string }[]; truncated: boolean }> {
  const createdAt = between(range, tz);
  const [failed, logs, revoked, locked] = await Promise.all([
    prisma.loginAttempt.findMany({ where: { success: false, createdAt }, orderBy: { createdAt: "desc" }, take: SECURITY_CAP, select: { id: true, email: true, userId: true, reason: true, createdAt: true, user: { select: { name: true } } } }),
    prisma.auditLog.findMany({
      where: { createdAt, OR: [{ entity: "User", action: { in: Object.keys(SECURITY_ACTIONS) } }, { entity: "UserPermission" }, { entity: "User", action: "update", detail: { contains: "role changed from" } }] },
      orderBy: { createdAt: "desc" }, take: SECURITY_CAP, select: { id: true, action: true, entity: true, detail: true, createdAt: true, targetUserId: true, user: { select: { name: true } }, targetUser: { select: { name: true } } },
    }),
    prisma.userSessionLog.findMany({ where: { endReason: { in: ["revoked", "locked"] }, endedAt: createdAt }, orderBy: { endedAt: "desc" }, take: SECURITY_CAP, select: { id: true, userId: true, endedAt: true, endReason: true, user: { select: { name: true } } } }),
    prisma.user.findMany({ where: { locked: true }, orderBy: { lockedAt: "desc" }, select: { id: true, name: true, lockedAt: true, lockReason: true } }),
  ]);
  const events: SecurityEvent[] = [
    ...failed.map((f) => ({ id: `l-${f.id}`, at: f.createdAt, type: "Failed login" as const, userId: f.userId, user: f.user?.name ?? `Unknown (${maskIdentifier(f.email)})`, by: "—", detail: FAILURE_TEXT[f.reason] ?? "Sign-in refused" })),
    ...logs.map((a) => ({
      id: `a-${a.id}`, at: a.createdAt, userId: a.targetUserId,
      type: (a.entity === "UserPermission" ? "Permission change" : SECURITY_ACTIONS[a.action] ?? "Role change") as SecurityType,
      user: a.targetUser?.name ?? "—", by: a.user?.name ?? "System", detail: a.detail,
    })),
    ...revoked.map((s) => ({ id: `s-${s.id}`, at: s.endedAt!, type: "Session ended by system" as const, userId: s.userId, user: s.user.name, by: "—", detail: s.endReason === "locked" ? "Account locked or deactivated while signed in" : "Signed out because the account or its password was changed" })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());

  const byAccount = new Map<string, { attempts: number; lastAt: Date }>();
  for (const e of events.filter((e) => e.type === "Failed login")) {
    const cur = byAccount.get(e.user);
    byAccount.set(e.user, { attempts: (cur?.attempts ?? 0) + 1, lastAt: cur?.lastAt ?? e.at });
  }
  return {
    events,
    repeated: [...byAccount].filter(([, v]) => v.attempts >= REPEATED_FAILURES).map(([account, v]) => ({ account, ...v })).sort((a, b) => b.attempts - a.attempts),
    locked: locked.map((u) => ({ id: u.id, name: u.name, lockedAt: u.lockedAt, reason: u.lockReason })),
    truncated: [failed, logs, revoked].some((l) => l.length === SECURITY_CAP),
  };
}

// ── One user ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export const ACTIVITY_PAGE_SIZE = 50;

export async function getUserProfile(userId: string, page: number, tz: string, now = new Date()) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true, active: true, locked: true, allBranches: true, lastLoginAt: true, roleRef: { select: { name: true } }, branches: { select: { branch: { select: { name: true } } } } } });
  if (!user) return null;
  const today = businessDateOfInstant(now, tz);
  const since = (days: number) => ({ gte: startOfDayInZone(addDaysText(today, -(days - 1)), tz) });
  const work = { userId, action: { notIn: NON_WORK_ACTIONS } };
  const [presence, logins, failed, sessions, total, last7, last30, lastLogin, lastLogoutAudit, lastLogoutSession, history, historyCount] = await Promise.all([
    getPresence(now),
    prisma.loginAttempt.count({ where: { userId, success: true } }),
    prisma.loginAttempt.count({ where: { userId, success: false } }),
    prisma.userSessionLog.findMany({ where: { userId }, orderBy: { loginAt: "desc" } }),
    prisma.auditLog.count({ where: work }),
    prisma.auditLog.count({ where: { ...work, createdAt: since(7) } }),
    prisma.auditLog.count({ where: { ...work, createdAt: since(30) } }),
    prisma.loginAttempt.findFirst({ where: { userId, success: true }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
    prisma.auditLog.findFirst({ where: { userId, action: "logout" }, orderBy: { createdAt: "desc" }, select: { createdAt: true } }),
    prisma.userSessionLog.findFirst({ where: { userId, endReason: "logout" }, orderBy: { endedAt: "desc" }, select: { endedAt: true } }),
    prisma.auditLog.findMany({ where: { userId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: (page - 1) * ACTIVITY_PAGE_SIZE, take: ACTIVITY_PAGE_SIZE, select: { id: true, createdAt: true, action: true, entity: true, branchName: true, detail: true } }),
    prisma.auditLog.count({ where: { userId } }),
  ]);
  const durations = sessions.map((s) => sessionDurationMs(s, now)).filter((d): d is number => d !== null);
  return {
    user: { id: user.id, name: user.name, email: user.email, role: user.roleRef.name, branch: user.allBranches ? "All Branches" : user.branches.map((b) => b.branch.name).join(", ") || "—", accountStatus: user.locked ? "Locked" : user.active ? "Active" : "Inactive", lastLoginAt: user.lastLoginAt },
    presence: presence.get(userId)!,
    stats: { logins, failedLogins: failed, sessions: sessions.length, avgSessionMs: average(durations), totalActions: total, last7, last30, lastLoginAt: lastLogin?.createdAt ?? null, lastLogoutAt: latest(lastLogoutAudit?.createdAt, lastLogoutSession?.endedAt) },
    history, historyCount,
  };
}

// ── Full histories for export (no token, no session reference, no IP address) ───────────────────────────────────────
export const EXPORT_CAP = 20_000;
export async function getLoginHistory(range: { from: string; to: string }, tz: string) {
  const rows = await prisma.loginAttempt.findMany({ where: { createdAt: between(range, tz) }, orderBy: { createdAt: "desc" }, take: EXPORT_CAP, select: { createdAt: true, success: true, reason: true, email: true, user: { select: { name: true } } } });
  return rows.map((r) => ({ at: r.createdAt, user: r.user?.name ?? `Unknown (${maskIdentifier(r.email)})`, success: r.success, detail: r.success ? "Successful login" : FAILURE_TEXT[r.reason] ?? "Sign-in refused" }));
}
export async function getSessionHistory(range: { from: string; to: string }, tz: string, now = new Date()) {
  const rows = await prisma.userSessionLog.findMany({ where: { loginAt: between(range, tz) }, orderBy: { loginAt: "desc" }, take: EXPORT_CAP, select: { loginAt: true, lastSeenAt: true, lastActivityAt: true, endedAt: true, endReason: true, user: { select: { name: true } } } });
  return rows.map((r) => ({ user: r.user.name, loginAt: r.loginAt, lastActivityAt: r.lastActivityAt, endedAt: r.endedAt, endReason: r.endReason, durationMs: sessionDurationMs(r, now) }));
}
