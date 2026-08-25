import { prisma } from "@/lib/db";
import { getBranchMetrics } from "@/lib/metrics";
import { getDistributions, getWarehouseBranches, getWarehouseStockRowsForWarehouses, getBranchStockRowsForBranches } from "@/lib/distribution";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getBranchAccess, branchWhere, branchIdWhere } from "@/lib/branchAccess";
import { compact, fmt, fmtDate, timeAgo, distributionNumber } from "@/lib/format";
import Icon from "@/components/shared/Icon";
import NewReportButton from "@/components/daily-reports/NewReportButton";
import StockAdjustmentForm from "@/components/inventory/StockAdjustmentForm";
import WarehouseStockTable from "@/components/inventory/WarehouseStockTable";
import BranchStockTable from "@/components/inventory/BranchStockTable";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import SummaryCard from "@/components/shared/SummaryCard";
import StatusBadge from "@/components/shared/StatusBadge";

const DIST_STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", completed: "Completed", cancelled: "Cancelled" };
const DIST_STATUS_TONE = { draft: "missing", submitted: "pending", approved: "pending", completed: "approved", cancelled: "blocked" } as const;

export const dynamic = "force-dynamic";

export default async function InventoryPage() {
  const { user, allowed } = await checkPageAccess("inventory", "view");
  if (!allowed) return <AccessDenied module="Inventory" />;
  const canCreateReport = await hasPermission(user.id, "daily-reports", "create");
  const canAdjustStock = await hasPermission(user.id, "inventory", "edit");
  const canCreateProduct = await hasPermission(user.id, "products", "create");
  // Selling price is a strictly separate permission from inventory itself — see the module
  // comment on setBranchPrice in app/actions.ts. canViewBranchPricing gates the column entirely
  // (e.g. the Warehouse Manager role has no grant on this module at all); canEditBranchPricing
  // further narrows to WHICH branches, resolved into editableBranchIds below.
  const [canViewBranchPricing, canEditBranchPricing] = await Promise.all([
    hasPermission(user.id, "branch-pricing", "view"),
    hasPermission(user.id, "branch-pricing", "edit"),
  ]);

  // Branches (not warehouses — a warehouse is the shared central resource every branch draws
  // from, not "another branch's data", so warehouse visibility stays unrestricted) are scoped
  // to this user's authorized branches everywhere below — the same rule as every other
  // branch-scoped module (see lib/branchAccess.ts).
  const access = await getBranchAccess(user.id, user.roleRef?.key);

  const [metrics, valuations, movements, recentDistributions, allBranches, allProducts, warehouses, regularBranches] = await Promise.all([
    getBranchMetrics(access.allBranches ? undefined : access.branchIds),
    // A null branchId is the warehouse's own valuation (see inventoryTable's `v.branchId ?? "wh"`
    // convention in lib/reports.ts) — always visible, same as every other warehouse figure.
    prisma.inventoryValuation.findMany({ where: access.allBranches ? {} : { OR: [{ branchId: null }, { branchId: { in: access.branchIds } }] }, orderBy: { periodEnding: "desc" } }),
    prisma.stockMovement.findMany({ where: branchWhere(access), orderBy: { date: "desc" }, take: 12, include: { product: true, branch: true } }),
    getDistributions(access.allBranches ? {} : { branchIds: access.branchIds }),
    prisma.branch.findMany({ where: { active: true, OR: [{ type: "warehouse" }, branchIdWhere(access)] }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
    prisma.product.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true, unit: true, barcode: true } }),
    getWarehouseBranches(),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
  ]);

  const [warehouseStockMap, branchStockMap] = await Promise.all([
    getWarehouseStockRowsForWarehouses(warehouses.map((w) => w.id)),
    getBranchStockRowsForBranches(regularBranches.map((b) => b.id)),
  ]);
  const warehouseStockByWarehouse = Object.fromEntries(warehouses.map((w) => [w.id, warehouseStockMap.get(w.id) ?? []]));
  const branchStockByBranch = Object.fromEntries(regularBranches.map((b) => [b.id, branchStockMap.get(b.id) ?? []]));

  // Same branch-access rule as everywhere else — an admin-tier role or allBranches can edit
  // any branch's prices; everyone else, only branches they're individually assigned to.
  const editableBranchIds = !canEditBranchPricing ? [] : access.allBranches ? regularBranches.map((b) => b.id) : access.branchIds;

  const latestMonthly: Record<string, number> = {};
  let warehouse = 0;
  for (const v of valuations) { const k = v.branchId ?? "wh"; if (v.periodType === "monthly" && latestMonthly[k] === undefined) { latestMonthly[k] = v.valueUsd; if (v.branchId === null) warehouse = v.valueUsd; } }
  const totalUsd = Object.values(latestMonthly).reduce((a, b) => a + b, 0);
  const branchTotal = metrics.reduce((a, b) => a + (b.monthlyValUsd ?? 0), 0);
  const maxBranch = Math.max(1, ...metrics.map((b) => b.monthlyValUsd ?? 0));

  return (
    <>
      <PageHeader
        title="Inventory"
        subtitle="Warehouse & branch stock · valuations · movement history"
        actions={<>{canAdjustStock && <StockAdjustmentForm branches={allBranches} products={allProducts} canCreateProduct={canCreateProduct} />}{canCreateReport && <NewReportButton label="Receive Products" />}</>}
      />

      <div className="grid mini-stats">
        <SummaryCard icon={<Icon name="finance" size={15} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label="Total inventory value" compact={false}>
          <div className="kpi-val">{totalUsd ? "$" + compact(totalUsd) : "—"}<span className="unit">warehouse + branches</span></div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="box" size={15} />} iconBg="var(--surface-2)" iconColor="var(--cdf)" label="Warehouse" compact={false}>
          <div className="kpi-val">{warehouse ? "$" + compact(warehouse) : "—"}<span className="unit">Head Office stock</span></div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="branch" size={15} />} iconBg="var(--good-soft)" iconColor="var(--good)" label="Branch stock" compact={false}>
          <div className="kpi-val">{branchTotal ? "$" + compact(branchTotal) : "—"}<span className="unit">{regularBranches.length} branch{regularBranches.length === 1 ? "" : "es"}</span></div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="transfer" size={15} />} iconBg="var(--warn-soft)" iconColor="var(--warn)" label="Movements logged" compact={false}>
          <div className="kpi-val">{movements.length}<span className="unit">recent</span></div>
        </SummaryCard>
      </div>

      <div style={{ marginTop: 16 }}><WarehouseStockTable warehouses={warehouses} stockByWarehouse={warehouseStockByWarehouse} /></div>
      <div style={{ marginTop: 16 }}>
        <BranchStockTable branches={regularBranches} stockByBranch={branchStockByBranch} canViewPricing={canViewBranchPricing} editableBranchIds={editableBranchIds} />
      </div>

      <div className="grid" style={{ gridTemplateColumns: "1.5fr 1fr", gap: 16, marginTop: 16 }}>
        <div className="card">
          <div className="card-head"><div><h3>Stock value by branch</h3><div className="sub">Latest monthly valuation — USD</div></div></div>
          <div style={{ padding: "8px 18px 18px" }}>
            {metrics.map((b) => (
              <div key={b.id} style={{ display: "flex", alignItems: "center", gap: 14, padding: "9px 0", borderTop: "1px solid var(--border)" }}>
                <div style={{ width: 70, fontWeight: 600, fontSize: 13 }}>{b.name}</div>
                <div style={{ flex: 1, height: 8, borderRadius: 5, background: "var(--surface-2)", overflow: "hidden" }}><i style={{ display: "block", height: "100%", width: `${((b.monthlyValUsd ?? 0) / maxBranch) * 100}%`, borderRadius: 5, background: "linear-gradient(90deg,var(--brand),var(--brand-2))" }} /></div>
                <div className="num" style={{ fontWeight: 660, width: 70, textAlign: "right" }}>{b.monthlyValUsd ? "$" + compact(b.monthlyValUsd) : "—"}</div>
              </div>
            ))}
          </div>
        </div>
        <div className="card">
          <div className="card-head"><div><h3>Recent movements</h3></div></div>
          <div className="feed" style={{ paddingBottom: 14 }}>
            {movements.length ? movements.map((m) => (
              // "+" when this row's own branch is the recipient (toName matches), "−" when it's
              // the sending side of a transfer (e.g. the warehouse leg of a Product Distribution
              // confirmation) — direction-aware now that "transfer" movements exist in both
              // directions, not just "receipt" (always inbound).
              <div className="feed-item stock" key={m.id}><div className="feed-dot" /><div><div className="feed-txt"><b>{m.toName === m.branch.name ? "+" : "−"}{fmt(m.quantity)}</b> {m.product?.name ?? "stock"} · {m.branch.name}</div><div className="feed-time">{timeAgo(m.date)}</div></div></div>
            )) : <div className="empty" style={{ padding: "40px 20px" }}><Icon name="inventory" className="ico" size={38} stroke={1.5} /><div>Stock movements appear here as you record receipts and transfers.</div></div>}
          </div>
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-head"><div><h3>Recent Distributions</h3><div className="sub">Warehouse → branch transfers</div></div></div>
        <div className="feed" style={{ paddingBottom: 14 }}>
          {recentDistributions.length ? recentDistributions.slice(0, 8).map((d) => (
            <div className="feed-item stock" key={d.id}>
              <div className="feed-dot" />
              <div>
                <div className="feed-txt"><b>{distributionNumber(d.seq)}</b> {d.warehouseName} → {d.branchNames.length <= 2 ? d.branchNames.join(", ") : `${d.branchNames.length} branches`} · {fmt(d.totalQtySent)} units <span style={{ marginLeft: 6 }}><StatusBadge status={d.status} tone={DIST_STATUS_TONE[d.status as keyof typeof DIST_STATUS_TONE] ?? "missing"} label={DIST_STATUS_LABEL[d.status] ?? d.status} /></span></div>
                <div className="feed-time">{fmtDate(d.date)}</div>
              </div>
            </div>
          )) : <div className="empty" style={{ padding: "40px 20px" }}><Icon name="transfer" className="ico" size={38} stroke={1.5} /><div>Distributions from the warehouse to branches appear here.</div></div>}
        </div>
      </div>
    </>
  );
}
