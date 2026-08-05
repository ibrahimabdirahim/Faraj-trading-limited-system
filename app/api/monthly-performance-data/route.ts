import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { hasPermission, canManageMonthlyProfit } from "@/lib/permissions";
import { getBranchMonthlyPerformance } from "@/lib/metrics";

// Feeds two consumers for one resolved (month, year): the Monthly Profit entry form's read-only
// operational summary (client picks out the one branch it needs) and the Branch Performance
// Comparison table on /monthly-branch-profit (renders the full array). Same hard rule as every
// other Monthly Branch Profit endpoint: canManageMonthlyProfit on top of the normal permission
// check, not instead of it.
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

  const rows = await getBranchMonthlyPerformance(month, year);
  return NextResponse.json({ rows });
}
