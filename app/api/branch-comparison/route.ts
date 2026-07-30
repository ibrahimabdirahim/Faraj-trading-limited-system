import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { hasPermission } from "@/lib/permissions";
import { getBranchComparison, resolveDateRange, withPctDiffVsTop, type DateRangePreset } from "@/lib/metrics";

const VALID_PRESETS: DateRangePreset[] = ["today", "yesterday", "week", "month", "custom"];

// Feeds the dashboard's Branch Comparison panel whenever the user changes the date filter —
// real getBranchComparison() data for whatever period was requested, never a default/estimate.
// Every "percentage difference" figure is computed here, relative to whichever branch has the
// most cash collected in the SAME requested period (never a stale cross-period comparison).
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  if (!(await hasPermission(user.id, "dashboard", "view"))) {
    return NextResponse.json({ error: "You do not have permission to view this." }, { status: 403 });
  }

  const sp = new URL(req.url).searchParams;
  const presetRaw = sp.get("preset");
  const preset: DateRangePreset = VALID_PRESETS.includes(presetRaw as DateRangePreset) ? (presetRaw as DateRangePreset) : "week";
  const customFrom = sp.get("from") ?? undefined;
  const customTo = sp.get("to") ?? undefined;

  const { from, to, label } = resolveDateRange(preset, customFrom, customTo);
  const rows = await getBranchComparison(from, to);

  return NextResponse.json({ rows: withPctDiffVsTop(rows), label, from: from.toISOString(), to: to.toISOString() });
}
