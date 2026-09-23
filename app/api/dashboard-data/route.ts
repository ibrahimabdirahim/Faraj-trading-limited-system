import { jsonNoStore } from "@/lib/apiResponse";
import { getCurrentUser } from "@/lib/session";
import { hasPermission } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";
import { resolveDateRange, type DateRangePreset } from "@/lib/metrics";
import { getDashboardFilteredData } from "@/lib/dashboardData";
import { getConfiguredTimezone } from "@/lib/timezone";

const VALID_PRESETS: DateRangePreset[] = ["today", "yesterday", "week", "month", "lastMonth", "year", "custom"];

// Feeds the Dashboard's single global date filter — every range-dependent KPI and all 3 charts
// are refetched from here together whenever the filter changes, so the numbers on screen always
// agree with each other (see DashboardFilteredSection). Point-in-time figures (Available Cash,
// Warehouse Stock, Top Performing Branches) are NOT part of this payload — they're server-rendered
// once (see app/(app)/page.tsx) and never change with the filter.
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return jsonNoStore({ error: "Not authenticated" }, { status: 401 });
  if (!(await hasPermission(user.id, "dashboard", "view"))) {
    return jsonNoStore({ error: "You do not have permission to view this." }, { status: 403 });
  }

  const sp = new URL(req.url).searchParams;
  const presetRaw = sp.get("preset");
  const preset: DateRangePreset = VALID_PRESETS.includes(presetRaw as DateRangePreset) ? (presetRaw as DateRangePreset) : "today";
  const customFrom = sp.get("from") ?? undefined;
  const customTo = sp.get("to") ?? undefined;

  const { from, to, label } = resolveDateRange(preset, await getConfiguredTimezone(), customFrom, customTo);
  // Same branch scope the server-rendered first load applies (see app/(app)/dashboard/page.tsx) —
  // this route is reachable directly, so it must never return figures for branches the caller
  // cannot see through the corresponding module page.
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const data = await getDashboardFilteredData(user.id, from, to, label, access);
  return jsonNoStore(data);
}
