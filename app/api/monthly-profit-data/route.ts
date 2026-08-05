import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { hasPermission, canManageMonthlyProfit } from "@/lib/permissions";
import { getMonthlyBranchProfits, getMonthlyProfitKpis } from "@/lib/branchProfit";

// Feeds the Dashboard's Monthly Branch Profit section's month/year picker — a separate payload
// from /api/dashboard-data since Monthly Profit is entered as discrete (branch, month, year)
// records, not a from/to range (see MonthlyProfitSection's own comment for why it isn't part of
// the global filter). Same hard rule as the module's page/actions: canManageMonthlyProfit on
// top of the normal permission check, not instead of it.
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  if (!(await hasPermission(user.id, "monthly-branch-profit", "view")) || !canManageMonthlyProfit(user.roleRef?.key)) {
    return NextResponse.json({ error: "You do not have permission to view this." }, { status: 403 });
  }

  const sp = new URL(req.url).searchParams;
  const now = new Date();
  const month = Number(sp.get("month")) || now.getMonth() + 1;
  const year = Number(sp.get("year")) || now.getFullYear();
  if (!Number.isInteger(month) || month < 1 || month > 12) return NextResponse.json({ error: "Invalid month." }, { status: 400 });
  if (!Number.isInteger(year) || year < 2000 || year > now.getFullYear() + 1) return NextResponse.json({ error: "Invalid year." }, { status: 400 });

  const [kpis, rows] = await Promise.all([
    getMonthlyProfitKpis(month, year),
    getMonthlyBranchProfits(month, year),
  ]);
  return NextResponse.json({ kpis, rows });
}
