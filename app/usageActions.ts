"use server";
// Full-history exports for the usage reports. Same permission as the Audit Log itself, checked here on the server.
import { requirePermission } from "@/lib/permissions";
import { prisma } from "@/lib/db";
import { getConfiguredTimezone, formatLocalDate, formatLocalTime } from "@/lib/timezone";
import { getLoginHistory, getSessionHistory, EXPORT_CAP } from "@/lib/usageAnalytics";
import { durationText, resolveUsageRange } from "@/lib/usageConfig";

type Cells = (string | number)[][];
// Re-validated server-side: whatever the browser sends becomes a well-formed range or the default.
const clean = (from: string, to: string) => resolveUsageRange(to, "custom", from, to);
const stamp = (d: Date, tz: string) => `${formatLocalDate(d, tz)} ${formatLocalTime(d, tz, { withZone: true })}`;

export async function getLoginHistoryExport(from: string, to: string): Promise<Cells> {
  await requirePermission("audit-log", "view");
  const tz = await getConfiguredTimezone();
  return (await getLoginHistory(clean(from, to), tz)).map((r) => [stamp(r.at, tz), r.user, r.success ? "Success" : "Failed", r.detail]);
}

export async function getSessionHistoryExport(from: string, to: string): Promise<Cells> {
  await requirePermission("audit-log", "view");
  const tz = await getConfiguredTimezone();
  return (await getSessionHistory(clean(from, to), tz)).map((r) => [r.user, stamp(r.loginAt, tz), stamp(r.lastActivityAt, tz), r.endedAt ? stamp(r.endedAt, tz) : "—", r.endReason || "—", r.durationMs === null ? "Still open" : durationText(r.durationMs)]);
}

export async function getUserActivityExport(userId: string): Promise<Cells> {
  await requirePermission("audit-log", "view");
  const tz = await getConfiguredTimezone();
  const rows = await prisma.auditLog.findMany({ where: { userId }, orderBy: { createdAt: "desc" }, take: EXPORT_CAP, select: { createdAt: true, action: true, entity: true, branchName: true, detail: true } });
  return rows.map((r) => [stamp(r.createdAt, tz), r.action, r.entity || "—", r.branchName || "—", r.detail]);
}
