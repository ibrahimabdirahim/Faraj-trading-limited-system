// Persistent, cross-session, per-user notifications — the in-app bell in
// components/layout/Topbar.tsx. Deliberately separate from lib/toast.ts's ephemeral
// client-side broadcasts (which stay exactly as they are, for immediate same-session action
// feedback); this is for things a DIFFERENT user needs to learn about later. No email/push —
// fetched on load + a short poll from the client, matching this app's fully request-driven
// style everywhere else.
import { prisma } from "./db";
import { ADMIN_TIER_ROLE_KEYS, type Module } from "./permissionTypes";
import { getSubmittedTodayCount, getActiveBranchCount } from "./metrics";
import { hasPermission } from "./permissions";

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

// ============================================================================
// NOTIFICATION BELL — "Requires Action" + grouped "Recent" sections. Both feed
// getNotificationsAction (app/actions.ts), which the bell dropdown polls every 60s (see
// components/layout/Topbar.tsx). Deliberately separate from lib/smartAlerts.ts (the Dashboard's
// own "Smart Alerts & Tasks" panel) — that surface answers "what needs management attention"
// company-wide; this one answers "what's awaiting MY action / happened recently," reachable from
// every page via the topbar, not just the Dashboard. The only overlap is Daily Reports, which
// both surfaces show — deliberately: the spec calls for a compact one-line version here, and it
// reuses the exact same two count functions (getSubmittedTodayCount/getActiveBranchCount) Smart
// Alerts and the Dashboard's own "Reports Today" KPI already use, never a second formula.
// ============================================================================

export type RequiresActionItem = { key: string; title: string; detail: string; href: string; linkLabel: string };

// Live, current-state counts — NOT derived from the Notification log. A "goods-receipt-pending"
// notification row stays in the table forever once created, even after that receipt is approved,
// so counting notification ROWS of that type would give a stale, ever-growing number. These
// query the real underlying record status directly, same as any approval-queue page would.
export async function getRequiresActionItems(userId: string): Promise<RequiresActionItem[]> {
  const [canViewDailyReports, canViewSuppliers] = await Promise.all([
    hasPermission(userId, "daily-reports", "view"),
    hasPermission(userId, "suppliers", "view"),
  ]);
  const items: RequiresActionItem[] = [];

  if (canViewDailyReports) {
    const [submitted, totalBranches] = await Promise.all([getSubmittedTodayCount(), getActiveBranchCount()]);
    const missing = Math.max(0, totalBranches - submitted);
    if (missing > 0) {
      items.push({
        key: "daily-reports", title: "Daily Reports",
        detail: `${missing} report${missing === 1 ? "" : "s"} missing today`,
        href: "/reports-daily", linkLabel: "View Reports",
      });
    }
  }

  if (canViewSuppliers) {
    const [pendingGoodsReceipts, pendingPayments, pendingDeclarations] = await Promise.all([
      prisma.goodsReceipt.count({ where: { status: "pending" } }),
      prisma.supplierPayment.count({ where: { status: "pending" } }),
      prisma.declarationPayment.count({ where: { status: "pending" } }),
    ]);
    if (pendingGoodsReceipts > 0) {
      items.push({
        key: "goods-receipts", title: "Goods Receipts",
        detail: `${pendingGoodsReceipts} awaiting approval`,
        href: "/suppliers/goods-received", linkLabel: "Review",
      });
    }
    if (pendingPayments > 0) {
      items.push({
        key: "payments", title: "Payments",
        detail: `${pendingPayments} awaiting approval`,
        href: "/suppliers/payments", linkLabel: "Review",
      });
    }
    if (pendingDeclarations > 0) {
      items.push({
        key: "declarations", title: "Declarations",
        detail: `${pendingDeclarations} awaiting approval`,
        href: "/suppliers/declarations", linkLabel: "Review",
      });
    }
  }

  return items;
}

export type RecentGroup = { key: string; icon: string; title: string; detail: string; href: string; linkLabel: string; tier: "attention" | "normal" };

// Every real `type` string notifyUsers() ever writes (see that function's own call sites in
// app/actions.ts) that ISN'T already covered by getRequiresActionItems above. "goods-receipt-
// pending", "declaration-payment-pending", and "supplier-payment-pending" are deliberately
// excluded here — those are already shown as live counts above; grouping their notification ROWS
// too would repeat the exact same fact a second time on the same panel.
const RECENT_TYPE_META: Record<string, { icon: string; title: string; href: string; linkLabel: string; tier: "attention" | "normal"; detail: (n: number) => string; module: Module }> = {
  "goods-receipt-approved": {
    icon: "📦", title: "Stock Received", href: "/inventory", linkLabel: "View Inventory", tier: "normal",
    detail: (n) => `${n} receipt${n === 1 ? "" : "s"} recorded recently`, module: "inventory",
  },
  "task-assigned": {
    icon: "📋", title: "Task Assigned", href: "/tasks-goals/tasks", linkLabel: "View Tasks", tier: "normal",
    detail: (n) => `${n} new task assignment${n === 1 ? "" : "s"}`, module: "tasks",
  },
  "task-reminder": {
    icon: "⏰", title: "Task Reminders", href: "/tasks-goals/tasks", linkLabel: "View Tasks", tier: "attention",
    detail: (n) => `${n} reminder${n === 1 ? "" : "s"}`, module: "tasks",
  },
  "task-due-today": {
    icon: "⏰", title: "Tasks Due Today", href: "/tasks-goals/tasks", linkLabel: "View Tasks", tier: "attention",
    detail: (n) => `${n} task${n === 1 ? "" : "s"} due today`, module: "tasks",
  },
};

const RECENT_WINDOW = 50;

// The last RECENT_WINDOW notifications (not strictly "created today") — a real, low-traffic
// business day can easily have zero notifications today while still having meaningful recent
// activity from the last few days worth grouping and showing; a strict today-only window would
// go empty on any quiet day even with plenty of real history just outside it. Select only `type`
// — nothing else is needed for counting.
//
// Every row is already scoped to this userId at creation time, but that alone doesn't guarantee
// the recipient can still access the area the notification links to (permissions can change, or a
// role can lose a module, after the notification was created) — so each type is also re-checked
// against its own module's current "view" permission before being shown, same as any other page
// link in this app.
export async function getRecentNotificationTypeCounts(userId: string): Promise<RecentGroup[]> {
  const rows = await prisma.notification.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: RECENT_WINDOW,
    select: { type: true },
  });
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.type, (counts.get(r.type) ?? 0) + 1);

  const modules = [...new Set(Object.values(RECENT_TYPE_META).map((m) => m.module))];
  const permEntries = await Promise.all(modules.map(async (m) => [m, await hasPermission(userId, m, "view")] as const));
  const canView = new Map(permEntries);

  const groups: RecentGroup[] = [];
  for (const [type, count] of counts) {
    const meta = RECENT_TYPE_META[type];
    if (!meta) continue; // Unknown/future type (or one already covered by Requires Action) — skip rather than show a raw type string.
    if (!canView.get(meta.module)) continue;
    groups.push({ key: type, icon: meta.icon, title: meta.title, detail: meta.detail(count), href: meta.href, linkLabel: meta.linkLabel, tier: meta.tier });
  }
  const tierRank: Record<RecentGroup["tier"], number> = { attention: 0, normal: 1 };
  groups.sort((a, b) => tierRank[a.tier] - tierRank[b.tier]);
  return groups;
}
