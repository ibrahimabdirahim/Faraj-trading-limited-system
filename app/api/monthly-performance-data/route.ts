import { jsonNoStore } from "@/lib/apiResponse";
import { getCurrentUser } from "@/lib/session";
import { hasPermission, canManageMonthlyProfit } from "@/lib/permissions";
import { getBranchMonthlyPerformance, startOfToday } from "@/lib/metrics";
import { getBranchAccess } from "@/lib/branchAccess";
import { getConfiguredTimezone } from "@/lib/timezone";

// Feeds two consumers for one resolved (month, year): the Monthly Profit entry form's read-only
// operational summary (client picks out the one branch it needs) and the Branch Performance
// Comparison table on /monthly-branch-profit (renders the full array). Same hard rule as every
// other Monthly Branch Profit endpoint: canManageMonthlyProfit on top of the normal permission
// check, not instead of it.
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return jsonNoStore({ error: "Not authenticated" }, { status: 401 });
  if (!(await hasPermission(user.id, "monthly-branch-profit", "view")) || !canManageMonthlyProfit(user.roleRef?.key)) {
    return jsonNoStore({ error: "You do not have permission to view this." }, { status: 403 });
  }

  const sp = new URL(req.url).searchParams;
  // UTC getters on a UTC-midnight-anchored business "today" (startOfToday(tz)) — never local
  // getters on a fresh `new Date()`, which resolved "current month/year" against the server's own
  // ambient timezone instead of the configured company one (2026-09-17 "LIVE server showing
  // incorrect dates" investigation).
  const now = startOfToday(await getConfiguredTimezone());
  const month = Number(sp.get("month")) || now.getUTCMonth() + 1;
  const year = Number(sp.get("year")) || now.getUTCFullYear();
  if (!Number.isInteger(month) || month < 1 || month > 12) return jsonNoStore({ error: "Invalid month." }, { status: 400 });
  if (!Number.isInteger(year) || year < 2000 || year > now.getUTCFullYear() + 1) return jsonNoStore({ error: "Invalid year." }, { status: 400 });

  // canManageMonthlyProfit already restricts this whole endpoint to Super/General Administrator
  // — both admin-tier, so this always resolves allBranches:true for anyone who can reach it
  // today. Threaded through anyway to match the page's own initial-load scoping (see
  // app/(app)/monthly-branch-profit/page.tsx) — the month/year refetch this endpoint serves
  // must never return a broader branch set than the page's first render did, in case that hard
  // rule is ever relaxed later.
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const rows = await getBranchMonthlyPerformance(month, year, access.allBranches ? undefined : access.branchIds);
  return jsonNoStore({ rows });
}
