"use client";
import { FALLBACK_NOTE, NOT_CONVERTED_NOTE } from "@/lib/reportingConversion";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import SearchInput from "@/components/shared/SearchInput";
import EmptyState from "@/components/shared/EmptyState";
import { toast } from "@/lib/toast";
import { setBranchPrice } from "@/app/actions";
import { fmt, unitMoney } from "@/lib/format";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Option = { id: string; name: string };
// unitCost/stockValue (2026-10-07 "Branch Stock valuation") are the INVENTORY CARRYING COST the goods
// left Central Stock with — the snapshot on each approved Goods Dispatch line, averaged per product
// (see BranchStockRow's own comment, lib/distribution.ts) — never Product.baseCost. uncostedQuantity:
// units on hand whose cost was never captured (dispatches approved before the snapshot existed, stock
// received straight at the branch); they are reported, not valued at an invented figure.
// stockValueCdf/stockValueUsd: the same value in each currency via the current company rate.
type StockRow = {
  productId: string; productName: string; unit: string; quantity: number;
  unitCost: number; costCurrency: string; stockValue: number;
  stockValueCdf: number; stockValueUsd: number;
  // 2026-11-19: how each currency's value was obtained — FINANCE_FALLBACK shows "≈", UNAVAILABLE shows NOT CONVERTED (never a silent 0).
  valueBasis?: { CDF: string; USD: string };
  costedQuantity: number; uncostedQuantity: number;
  sellingPrice: number | null; priceCurrency: string | null;
};

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// Inline-editable selling price cell — only rendered interactive when the viewer can edit THIS
// specific branch's prices (own branch, or admin-tier/allBranches — enforced again server-side
// by setBranchPrice regardless of what this component allows client-side).
function SellingPriceCell({ branchId, row, editable }: { branchId: string; row: StockRow; editable: boolean }) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(row.sellingPrice ? String(row.sellingPrice) : "");
  const [currency, setCurrency] = useState(row.priceCurrency ?? "CDF");
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      const res = await setBranchPrice({ branchId, productId: row.productId, sellingPrice: parseNum(value), currency });
      if (res.ok) { setEditing(false); toast("Selling price updated", `${row.productName} · ${fmt(parseNum(value))} ${currency}`); router.refresh(); }
      else toast("Could not update price", res.error, "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not update price", "Something went wrong. Please try again.", "err");
    } finally {
      setSaving(false);
    }
  }

  if (!editable) {
    return <span className="num">{row.sellingPrice !== null ? `${fmt(row.sellingPrice)} ${row.priceCurrency}` : <span style={{ color: "var(--muted)" }}>Not set</span>}</span>;
  }
  if (!editing) {
    return (
      <button
        className="icon-btn" style={{ display: "inline-flex", alignItems: "center", gap: 5, width: "auto", padding: "3px 8px" }}
        onClick={() => setEditing(true)} title="Edit selling price"
      >
        {row.sellingPrice !== null ? `${fmt(row.sellingPrice)} ${row.priceCurrency}` : <span style={{ color: "var(--muted)" }}>Set price</span>}
        <Icon name="edit" size={12} />
      </button>
    );
  }
  return (
    <div style={{ display: "flex", gap: 4, alignItems: "center", justifyContent: "flex-end" }}>
      <select className="field num" style={{ width: 60, padding: "4px 4px" }} value={currency} onChange={(e) => setCurrency(e.target.value)}>
        <option>CDF</option><option>USD</option>
      </select>
      <input className="field num" style={{ width: 90, padding: "4px 6px" }} value={value} onChange={(e) => setValue(e.target.value)} placeholder="0" autoFocus />
      <button className="icon-btn" disabled={saving} onClick={save} title="Save"><Icon name="check" size={14} /></button>
      <button className="icon-btn" disabled={saving} onClick={() => setEditing(false)} title="Cancel"><Icon name="x" size={14} /></button>
    </div>
  );
}

// The Branch Manager/Admin view — Product/Quantity/Unit Cost/Stock Value, PLUS Selling Price
// (the one stock view in the app that shows it — see getBranchStockRows in lib/distribution.ts).
// canViewPricing/canEditForBranch are resolved server-side (branch-pricing permission + own-branch
// scoping) and passed in, not re-derived here.
// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
const SORTERS = {
  product: (r: StockRow) => r.productName, quantity: (r: StockRow) => r.quantity, unitCost: (r: StockRow) => r.unitCost,
  stockValue: (r: StockRow) => r.stockValueCdf, sellingPrice: (r: StockRow) => r.sellingPrice,
};

export default function BranchStockTable({
  branches, stockByBranch, canViewPricing, editableBranchIds,
}: {
  branches: Option[]; stockByBranch: Record<string, StockRow[]>; canViewPricing: boolean; editableBranchIds: string[];
}) {
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const [q, setQ] = useState("");

  const rows = useMemo(() => {
    const all = stockByBranch[branchId] ?? [];
    return q ? all.filter((r) => r.productName.toLowerCase().includes(q.toLowerCase())) : all;
  }, [stockByBranch, branchId, q]);

  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(rows, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  const totalValueByCurrency = useMemo(() => {
    const totals = new Map<string, number>();
    for (const r of rows) totals.set(r.costCurrency, (totals.get(r.costCurrency) ?? 0) + r.stockValue);
    return totals;
  }, [rows]);

  if (branches.length === 0) {
    return <EmptyState icon="branch" title="No branches configured" />;
  }

  const editableHere = editableBranchIds.includes(branchId);

  return (
    <div className="card">
      <div className="card-head">
        <div><h3>Branch Stock</h3></div>
      </div>
      <div style={{ display: "flex", gap: 10, padding: "0 18px 12px", flexWrap: "wrap", alignItems: "center" }}>
        <select className="field" style={{ width: "auto" }} value={branchId} onChange={(e) => setBranchId(e.target.value)}>
          {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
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
            <thead>
              <tr>
                {h("Product", "product")}{h("Quantity", "quantity", "num")}{h("Unit Cost", "unitCost", "num")}{h("Stock Value", "stockValue", "num")}
                {canViewPricing && h("Selling Price", "sellingPrice", "num")}
              </tr>
            </thead>
            <tbody>
              {sorted.map((r) => (
                <tr key={r.productId}>
                  <td className="t-name">{r.productName}</td>
                  <td className="num">{fmt(r.quantity)} {r.unit}</td>
                  {/* The carrying unit cost the goods left Central with (see StockRow above). "—" when none of
                      the units on hand carries a captured cost. */}
                  <td className="num t-sub" title={r.uncostedQuantity > 0 ? `Historical branch dispatch cost unavailable for ${fmt(r.uncostedQuantity)} ${r.unit} — not included in the stock value` : undefined}>
                    {r.costedQuantity > 0 ? unitMoney(r.unitCost, r.costCurrency as "CDF" | "USD") : "—"}
                    {r.uncostedQuantity > 0 && <div className="t-sub" style={{ fontSize: 10.5, color: "var(--warn)" }}>Cost unavailable: {fmt(r.uncostedQuantity)} {r.unit}</div>}
                  </td>
                  <td className="num" style={{ fontWeight: 640 }}>
                    <div>{r.valueBasis?.CDF === "UNAVAILABLE" ? <span className="fp-warn" title={NOT_CONVERTED_NOTE}>NOT CONVERTED</span> : <>{fmt(r.stockValueCdf)} FC{r.valueBasis?.CDF === "FINANCE_FALLBACK" && <span className="fp-approx" title={FALLBACK_NOTE}> ≈</span>}</>}</div>
                    <div className="t-sub">{r.valueBasis?.USD === "UNAVAILABLE" ? <span className="fp-warn" title={NOT_CONVERTED_NOTE}>NOT CONVERTED</span> : <>${fmt(r.stockValueUsd, 2)}{r.valueBasis?.USD === "FINANCE_FALLBACK" && <span className="fp-approx" title={FALLBACK_NOTE}> ≈</span>}</>}</div>
                  </td>
                  {canViewPricing && <td className="num"><SellingPriceCell branchId={branchId} row={r} editable={editableHere} /></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
