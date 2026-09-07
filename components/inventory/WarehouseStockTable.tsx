"use client";
import { useMemo, useState } from "react";
import Icon from "@/components/shared/Icon";
import SearchInput from "@/components/shared/SearchInput";
import EmptyState from "@/components/shared/EmptyState";
import { fmt } from "@/lib/format";

type Option = { id: string; name: string };
type StockRow = { productId: string; productName: string; unit: string; available: number; unitCost: number; costCurrency: string; stockValue: number };

// Central Stock (Head Office) view — Product/Available/Unit Cost/Stock Value ONLY. No selling
// price anywhere on this component, deliberately (see the module comment on setBranchPrice in
// app/actions.ts) — this is the cost side of inventory, not the branch's pricing decision.
// "warehouses" here is the underlying Branch.type==="warehouse" record(s) (see getCentralBranch's
// own comment in lib/distribution.ts) — surfaced to the user only as "Central Stock", never as a
// warehouse concept they need to manage. Normally there is exactly one; the selector below only
// appears if more than one such record exists.
export default function WarehouseStockTable({ warehouses, stockByWarehouse }: { warehouses: Option[]; stockByWarehouse: Record<string, StockRow[]> }) {
  const [warehouseId, setWarehouseId] = useState(warehouses[0]?.id ?? "");
  const [q, setQ] = useState("");

  const rows = useMemo(() => {
    const all = stockByWarehouse[warehouseId] ?? [];
    return q ? all.filter((r) => r.productName.toLowerCase().includes(q.toLowerCase())) : all;
  }, [stockByWarehouse, warehouseId, q]);

  const totalValueByCurrency = useMemo(() => {
    const totals = new Map<string, number>();
    for (const r of rows) totals.set(r.costCurrency, (totals.get(r.costCurrency) ?? 0) + r.stockValue);
    return totals;
  }, [rows]);

  if (warehouses.length === 0) {
    return <EmptyState icon="inventory" title="No Central Stock location configured" description="Create a branch with Type: Warehouse in Settings → Branches first." />;
  }

  return (
    <div className="card">
      <div className="card-head">
        <div><h3>Central Stock</h3><div className="sub">Quantity on hand at Head Office, valued at catalogue cost — no selling prices</div></div>
      </div>
      <div style={{ display: "flex", gap: 10, padding: "0 18px 12px", flexWrap: "wrap", alignItems: "center" }}>
        {warehouses.length > 1 && (
          <select className="field" style={{ width: "auto" }} value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)}>
            {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </select>
        )}
        <SearchInput value={q} onChange={setQ} placeholder="Search product…" width={220} />
        <div style={{ marginLeft: "auto", fontSize: 12, color: "var(--muted)" }}>
          Total: <b style={{ color: "var(--text)" }}>
            {[...totalValueByCurrency.entries()].map(([cur, v]) => `${cur === "USD" ? "$" : ""}${fmt(v, cur === "USD" ? 2 : 0)}${cur === "CDF" ? " CDF" : ""}`).join(" · ") || "0 CDF"}
          </b>
        </div>
      </div>
      {rows.length === 0 ? (
        <EmptyState icon="search" title="No matching products" />
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Product</th><th className="num">Quantity</th><th className="num">Unit Cost</th><th className="num">Stock Value</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.productId}>
                  <td className="t-name">{r.productName}</td>
                  <td className="num">{fmt(r.available)} {r.unit}</td>
                  <td className="num t-sub">{fmt(r.unitCost)} {r.costCurrency}</td>
                  <td className="num" style={{ fontWeight: 640 }}>{fmt(r.stockValue)} {r.costCurrency}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div style={{ padding: "6px 18px 14px", fontSize: 11, color: "var(--muted)", display: "flex", alignItems: "center", gap: 5 }}>
        <Icon name="info" size={12} />Branch selling prices are set by each branch separately and never shown here.
      </div>
    </div>
  );
}
