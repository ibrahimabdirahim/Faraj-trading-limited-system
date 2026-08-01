import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { hasPermission } from "@/lib/permissions";
import { REPORTS, SUPPLIER_REPORT_SLUGS } from "@/lib/reports";
import { listGeneratedReports } from "@/lib/reportHistory";
import { dayStart, addDays } from "@/lib/metrics";

// Backs the "All Reports" page's interactive search/filter/sort. A user only sees history rows
// for report types they could actually generate — mirrors reportRequiredModule's split between
// the "reports" and "suppliers" modules, same as every export route already enforces per-type.
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Not authenticated" }, { status: 401 });

  const [canReports, canSuppliers] = await Promise.all([
    hasPermission(user.id, "reports", "view"),
    hasPermission(user.id, "suppliers", "view"),
  ]);
  if (!canReports && !canSuppliers) return NextResponse.json({ error: "You do not have permission to view reports." }, { status: 403 });

  const sp = new URL(req.url).searchParams;
  const search = sp.get("search") || undefined;
  const fromStr = sp.get("from");
  const toStr = sp.get("to");
  const slug = sp.get("slug") || undefined;
  const generatedById = sp.get("generatedById") || undefined;
  const sort = sp.get("sort") === "oldest" ? "oldest" as const : "newest" as const;

  // Whitelist of slugs this user is allowed to see history for, undefined meaning "no
  // restriction" (full access to both domains).
  const slugIn: string[] | undefined = canReports && canSuppliers
    ? undefined
    : canSuppliers
      ? SUPPLIER_REPORT_SLUGS
      : REPORTS.map((r) => r.slug).filter((s) => !SUPPLIER_REPORT_SLUGS.includes(s));

  const rows = await listGeneratedReports({
    search,
    from: fromStr ? dayStart(new Date(fromStr + "T00:00:00")) : undefined,
    to: toStr ? addDays(dayStart(new Date(toStr + "T00:00:00")), 1) : undefined,
    slug,
    slugIn,
    generatedById,
    sort,
  });

  return NextResponse.json({ rows });
}
