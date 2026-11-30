"use client";
import UnitValueEquivalent from "@/components/shared/UnitValueEquivalent";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import { fmt, money, unitMoney } from "@/lib/format";
import { getDeclarerProductStockDetailAction } from "@/app/actions";
import type { DeclarerProductStockDetail } from "@/lib/declarers";
import { declarerLayersValueIn, declarerPurchasePriceIn, declarerLandedCostIn } from "@/lib/inventoryExport";
import { buildMovementHistory, filterMovements, MOVEMENT_TYPE_LABEL, type MovementFilter, type MovementRow } from "@/lib/declarerMovementHistory";
import type { CurrencyCode } from "@/lib/currencyOptions";

// The audit-trail drill-down behind ONE Declarer's ONE product row on the Inventory page's
// Declarer Stock section (2026-09-14 "Declarer Stock — complete fix", §10) — "Opening Stock +
// Purchases − Approved Dispatches = Current Stock", made transparent, plus every underlying
// purchase/dispatch line item with its own date/reference/cost. Deliberately a SEPARATE modal
// from ProductDetailModal (which stays Central/Branch-Stock-focused, unchanged) rather than
// overloading that one component with a third, declarer-scoped mode — the data and the question
// being answered ("where did THIS declarer's THIS product quantity come from?") are both
// genuinely different from "what's this product's Central/Branch Stock position?".
// `currency` (2026-11-17): the display currency selected on the Declarer Stock card — the summary lines show it, exactly like the View All row this was opened from; the layer table below keeps each batch's ORIGINAL recorded amounts and currency.
export default function DeclarerStockDetailModal({ declarerId, productId, onClose, currency }: { declarerId: string; productId: string; onClose: () => void; currency?: CurrencyCode }) {
  const [detail, setDetail] = useState<DeclarerProductStockDetail | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    getDeclarerProductStockDetailAction(declarerId, productId).then((d) => { if (!cancelled) { setDetail(d); setLoading(false); } });
    return () => { cancelled = true; };
  }, [declarerId, productId]);

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 1000, width: "96vw" }}>
        <div className="modal-head"><Icon name="file" size={20} stroke={2} /><h3>{detail ? `${detail.productName} — ${detail.declarerName}` : "Declarer Stock Detail"}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body" style={{ maxHeight: "74vh", overflowY: "auto" }}>
          {loading ? (
            <div style={{ color: "var(--muted)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>Loading…</div>
          ) : !detail ? (
            <div style={{ color: "var(--muted)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>Not found.</div>
          ) : (
            <>
              {/* 2026-11-19: ONE compact header + ONE unified "Cost & Movement History" table (replaces the separate Cost layers / Purchase / Adjustment / Dispatch tables). Presentation only: every figure below is copied from
                  getDeclarerProductStockDetail's FIFO replay (lib/declarerMovementHistory.ts re-arranges it, never recomputes it); the summary values read the same shared helpers as the View table. */}
              {(() => {
                const dcur = (currency ?? (detail.currency === "USD" ? "USD" : "CDF")) as CurrencyCode;
                const none = detail.unitCostSource === "no-purchase-history";
                const lc = declarerLandedCostIn(detail, dcur), pp = declarerPurchasePriceIn(detail, dcur);
                const warn = detail.unknownCostQuantity > 0 ? `${fmt(detail.unknownCostQuantity)} ${detail.unit} with no recorded cost — counted in the balance, not valued` : none ? "No price recorded" : pp.unavailable || lc.unavailable ? `No saved exchange rate to show this price in ${dcur}` : null;
                const mark = warn ? <span className="decl-warn" title={warn} aria-label={warn}> ⚠</span> : null;
                const sv = declarerLayersValueIn(detail, dcur);
                const field = (label: string, value: React.ReactNode, col: string, strong = false) => (<div className="mh-field"><span className="mh-label">{label}</span><span className={`mh-value${strong ? " strong" : ""}`} data-col={col}>{value}</span></div>);
                return (
                  <div className="mh-header" data-testid="decl-summary">
                    {field("Product", detail.productName, "summary-product", true)}
                    {field("Declarer", detail.declarerName, "summary-declarer")}
                    {field("Category", detail.category ?? "—", "summary-category")}
                    {field("Current Stock", <span style={{ color: detail.quantity < 0 ? "var(--crit)" : undefined }}>{fmt(detail.quantity)} {detail.unit}</span>, "summary-balance", true)}
                    {field(`Landed Unit Cost (FIFO, ${dcur})`, <>{none ? "—" : lc.text}{mark}</>, "summary-landed")}
                    {field(`Stock Value (${dcur})`, none && sv == null ? "—" : sv == null ? "—" : money(sv, dcur), "detail-value", true)}
                  </div>
                );
              })()}
              <MovementHistory detail={detail} currency={currency} />
            </>
          )}
        </div>
        <div className="modal-foot"><button className="btn btn-primary" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}

const cur = (c: string) => c as "CDF" | "USD";
const FILTERS: { id: MovementFilter; label: string }[] = [{ id: "all", label: "All" }, { id: "in", label: "Purchases & opening" }, { id: "out", label: "Dispatches" }, { id: "adjustments", label: "Adjustments" }];

// The ONE history table. Running balances are computed over the COMPLETE history, so a filter only hides rows — it never changes a balance.
export function MovementHistory({ detail, currency }: { detail: DeclarerProductStockDetail; currency?: CurrencyCode }) {
  const [filter, setFilter] = useState<MovementFilter>("all");
  const all = buildMovementHistory(detail); const rows = filterMovements(all, filter);
  const unit = detail.unit;
  const unitCostCell = (r: MovementRow) => {
    if (r.layer) {
      const l = r.layer;
      if (!l.costKnown) return <span className="t-sub" title="No recorded cost: the units are counted, never given an invented cost">— <span className="valuation-note">no purchase price</span></span>;
      const parts = [`price ${unitMoney(l.purchase, cur(l.currency))}`, ...(l.declarationFee > 0 ? [`+ fee ${unitMoney(l.declarationFee, cur(l.currency))}`] : []), ...(l.transport > 0 ? [`+ transport ${unitMoney(l.transport, cur(l.currency))}`] : [])];
      const other = currency && currency !== l.currency;
      return (<>
        <div style={{ fontWeight: 600 }}>{unitMoney(l.landed, cur(l.currency))}</div>
        {r.type === "adjustment-in" && <div className="valuation-note">at last purchase price</div>}
        <div className="t-sub" style={{ fontSize: 11 }}>{parts.join(" ")}</div>
        {other && <UnitValueEquivalent amount={l.landed} currency={cur(l.currency)} rate={l.exchangeRate} />}
        {other && !(l.exchangeRate != null && Number.isFinite(l.exchangeRate) && l.exchangeRate > 0) && <span className="valuation-note">no saved exchange rate — not converted</span>}
      </>);
    }
    if (r.type === "dispatch-pending") return <span className="t-sub">—</span>;
    const costed = r.consumed.filter((c) => c.costKnown);
    if (costed.length === 0) return <span className="t-sub">— <span className="valuation-note">no costed layer</span></span>;
    const first = costed[0]; const single = costed.every((c) => c.currency === first.currency && c.landedUnitCost === first.landedUnitCost);
    return single ? <div style={{ fontWeight: 600 }}>{unitMoney(first.landedUnitCost, cur(first.currency))}</div> : <div className="t-sub" style={{ fontWeight: 600 }}>{costed.length} layers ↓</div>;
  };
  return (
    <div data-testid="decl-history" style={{ marginTop: 14 }}>
      <div className="mh-title-row">
        <h4 className="mh-title">Cost &amp; Movement History</h4>
        <div className="mh-filters" role="group" aria-label="Filter movements">
          {FILTERS.map((f) => <button key={f.id} type="button" className={`mh-chip${filter === f.id ? " on" : ""}`} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>{f.label}</button>)}
        </div>
      </div>
      <div className="t-sub" style={{ fontSize: 12.5, margin: "4px 0 8px" }} data-testid="decl-history-note">Inventory movements are displayed chronologically. Approved dispatches consume the oldest available cost layers using FIFO.</div>
      {all.length === 0 ? (
        <div style={{ fontSize: 12.5, color: "var(--muted)" }}>No movements recorded for this declarer/product.</div>
      ) : (
        <div className="table-wrap mh-wrap">
          <table className="mh-table">
            <thead><tr><th>Date</th><th>Type</th><th>Reference / Description</th><th className="num">Stock In</th><th className="num">Stock Out</th><th className="num">Unit Cost</th><th className="num">Running Balance</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.key} className={r.type === "dispatch-pending" ? "mh-pending" : undefined} data-type={r.type}>
                  <td className="t-sub" style={{ whiteSpace: "nowrap" }}>{fmtDay(r.date)}</td>
                  <td>{r.driverName
                    // A dispatch with a driver is identified by the driver's name (2026-11-28); the small line keeps it recognisable as a dispatch.
                    ? <><span className={`mh-type mh-${r.tone}`}>{r.driverName}</span><div className="t-sub" style={{ fontSize: 11 }}>{MOVEMENT_TYPE_LABEL[r.type]}</div></>
                    : <span className={`mh-type mh-${r.tone}`}>{MOVEMENT_TYPE_LABEL[r.type]}</span>}</td>
                  <td className="mh-desc">
                    <div>{r.description || "—"}</div>
                    {r.notes && <div className="t-sub" style={{ fontSize: 11.5 }}>{r.notes}</div>}
                    {r.layer && r.layer.costKnown && <div className="t-sub" style={{ fontSize: 11.5 }} data-col="layer-left">Left {fmt(r.layer.remaining)} of {fmt(r.layer.originalQuantity)}{r.layer.remaining <= 0 ? " (used up)" : ` · value left ${money(r.layer.valueRemaining, cur(r.layer.currency))}`}</div>}
                    {r.layer && !r.layer.costKnown && <div className="t-sub" style={{ fontSize: 11.5 }} data-col="layer-left">Left {fmt(r.layer.remaining)} of {fmt(r.layer.originalQuantity)} · not valued</div>}
                    {r.consumed.length > 0 && <div className="mh-fifo" data-col="fifo">FIFO: {r.consumed.map((c) => `${fmt(c.quantity)} @ ${c.costKnown ? unitMoney(c.landedUnitCost, cur(c.currency)) : "—"} (${fmtDay(c.layerDate)})`).join(" + ")}</div>}
                    {r.uncostedOut > 0 && <div className="mh-fifo" style={{ color: "var(--crit)" }}>{fmt(r.uncostedOut)} {unit} had no matching stock on hand or no recorded cost — counted, not valued</div>}
                  </td>
                  <td className="num mh-in">{r.stockIn ? `+${fmt(r.stockIn)}` : ""}</td>
                  <td className="num mh-out">{r.stockOut ? `−${fmt(r.stockOut)}` : ""}</td>
                  <td className="num mh-cost">{unitCostCell(r)}</td>
                  <td className="num mh-bal" style={{ color: r.running < 0 ? "var(--crit)" : undefined }}>{fmt(r.running)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot><tr className="report-totals-row">
              <td colSpan={3}>Current Stock</td><td className="num mh-in">+{fmt(all.reduce((a, r) => a + r.stockIn, 0))}</td><td className="num mh-out">{all.some((r) => r.stockOut > 0) ? `−${fmt(all.reduce((a, r) => a + r.stockOut, 0))}` : ""}</td><td></td><td className="num mh-bal" data-col="history-total">{fmt(detail.quantity)} {unit}</td>
            </tr></tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
// "YYYY-MM-DD" (a stored business date) → "DD Mon YYYY" by slicing the string — never through a Date, so no timezone can shift it.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtDay(d: string): string { const [y, m, dd] = d.split("-"); return y && m && dd && MONTHS[Number(m) - 1] ? `${dd} ${MONTHS[Number(m) - 1]} ${y}` : d || "—"; }
