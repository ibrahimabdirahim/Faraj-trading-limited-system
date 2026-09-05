// Persistent, cross-session, per-user notifications — the in-app bell in
// components/layout/Topbar.tsx. Deliberately separate from lib/toast.ts's ephemeral
// client-side broadcasts (which stay exactly as they are, for immediate same-session action
// feedback); this is for things a DIFFERENT user needs to learn about later. No email/push —
// fetched on load + a short poll from the client, matching this app's fully request-driven
// style everywhere else.
import { prisma } from "./db";
import { ADMIN_TIER_ROLE_KEYS } from "./permissionTypes";

export type NotifyPayload = { type: string; title: string; body?: string; href?: string };

export async function notifyUsers(userIds: string[], payload: NotifyPayload): Promise<void> {
  const unique = [...new Set(userIds)];
  if (!unique.length) return;
  await prisma.notification.createMany({
    data: unique.map((userId) => ({ userId, type: payload.type, title: payload.title, body: payload.body ?? "", href: payload.href })),
  });
}

export async function resolveAdminTierUserIds(): Promise<string[]> {
  const users = await prisma.user.findMany({
    where: { active: true, roleRef: { key: { in: ADMIN_TIER_ROLE_KEYS } } },
    select: { id: true },
  });
  return users.map((u) => u.id);
}

export async function getUnreadCount(userId: string): Promise<number> {
  return prisma.notification.count({ where: { userId, readAt: null } });
}

export async function getRecentNotifications(userId: string, limit = 20) {
  return prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: limit });
}

// The full-history counterpart to getRecentNotifications' fixed 20-row dropdown feed — every
// notification a user has ever received stays reachable here (never deleted, never expired), in
// deterministic newest-first order, paginated so an active user's notification count never
// silently stops being viewable.
export async function getNotificationHistoryPage(userId: string, offset: number, pageSize: number) {
  const rows = await prisma.notification.findMany({
    where: { userId }, orderBy: { createdAt: "desc" }, skip: offset, take: pageSize + 1,
  });
  return { items: rows.slice(0, pageSize), hasMore: rows.length > pageSize };
}

// Scoped by userId too, so one user can't mark another's notification read via a guessed id.
export async function markRead(id: string, userId: string): Promise<void> {
  await prisma.notification.updateMany({ where: { id, userId }, data: { readAt: new Date() } });
}

export async function markAllRead(userId: string): Promise<void> {
  await prisma.notification.updateMany({ where: { userId, readAt: null }, data: { readAt: new Date() } });
}
