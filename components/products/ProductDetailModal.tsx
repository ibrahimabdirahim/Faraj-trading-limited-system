"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useEffect, useState } from "react";
import Icon from "@/components/shared/Icon";
import Pagination from "@/components/shared/Pagination";
import StatusBadge from "@/components/shared/StatusBadge";
import { getProductStockStatsAction, getProductTransactionHistoryPageAction } from "@/app/actions";
import { fmt, fmtDate, money, unitMoney } from "@/lib/format";
import { computeStockStatus } from "@/lib/stockStatus";
import type { ProductStockStats, ProductTransactionRow } from "@/lib/distribution";
import { ledgerMovement, ledgerDetails, ledgerQuantities, ledgerRowTitle } from "@/lib/centralLedgerDisplay";

const STOCK_STATUS_TONE = { Normal: "approved", "Low Stock": "pending", "Out of Stock": "blocked" } as const;

// Transaction history is fetched entirely client-side (unlike PurchasesTable/PaymentsTable, which
// get their first page from a server-rendered parent page.tsx) — this modal opens dynamically for
// whichever product was clicked, with no server component of its own to seed an initial page from.
// So it manages its own load-more state directly rather than via lib/useLoadMore.ts, whose
// `initialItems` contract assumes that first page already exists when the component mounts.
// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
const SORTERS = {
  date: (r: ProductTransactionRow) => new Date(r.date).getTime(), source: (r: ProductTransactionRow) => ledgerMovement(r),
  received: (r: ProductTransactionRow) => ledgerQuantities(r).received, dispatched: (r: ProductTransactionRow) => ledgerQuantities(r).dispatched, balance: (r: ProductTransactionRow) => r.balance ?? null,
  value: (r: ProductTransactionRow) => r.value, reference: (r: ProductTransactionRow) => ledgerDetails(r), user: (r: ProductTransactionRow) => r.recordedByName,
};

// supplierPrice / valuation (2026-09-25): the SAME figures the Products table row already carries
// (last purchase price; Central Stock Price × Central Stock quantity from the canonical warehouse
// loader) — passed through rather than re-fetched, so the modal can never disagree with the table.
export default function ProductDetailModal({ productId, productName, supplierPrice = null, valuation = null, onClose }: {
  productId: string; productName: string;
  supplierPrice?: { unitCost: number; currency: "CDF" | "USD" } | null;
  // goodsUnitCost/goodsValue/dispatchTransportValue (2026-10-01): the breakdown of the same landed
  // inventoryValue — optional so a caller without the breakdown still renders the totals.
  valuation?: { unitCost: number; currency: "CDF" | "USD"; available: number; inventoryValue: number; goodsUnitCost?: number; goodsValue?: number; dispatchTransportValue?: number } | null;
  onClose: () => void;
}) {
  const [detail, setDetail] = useState<ProductStockStats | null>(null);
  const [history, setHistory] = useState<ProductTransactionRow[]>([]);
  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(history, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyLoadingMore, setHistoryLoadingMore] = useState(false);
  const [historyHasMore, setHistoryHasMore] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getProductStockStatsAction(productId).then((d) => { if (!cancelled) setDetail(d); });
    getProductTransactionHistoryPageAction(productId, 0).then((page) => {
      if (cancelled) return;
      setHistory(page.items);
      setHistoryHasMore(page.hasMore);
      setHistoryLoading(false);
    });
    return () => { cancelled = true; };
  }, [productId]);

  async function loadMoreHistory() {
    setHistoryLoadingMore(true);
    try {
      const page = await getProductTransactionHistoryPageAction(productId, history.length);
      setHistory((prev) => [...prev, ...page.items]);
      setHistoryHasMore(page.hasMore);
    } finally {
      setHistoryLoadingMore(false);
    }
  }

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      {/* 2026-11-17: widened (was 640) — the Central ledger has 11 columns (Stock Source / Quantity Received / Balance Remaining were pushed off-screen); capped at 94vw so it still fits small screens. */}
      <div className="modal" style={{ maxWidth: "min(1080px, 94vw)", width: "100%" }}>
        <div className="modal-head"><Icon name="box" size={20} stroke={2} /><h3>{productName}</h3>
          <button className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body" style={{ maxHeight: "70vh", overflowY: "auto" }}>
          {!detail ? (
            <div style={{ color: "var(--muted)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>Loading…</div>
          ) : (
            <>
              <div className="review-block">
                <div className="review-line"><span className="rl">Opening Quantity</span><span className="rv num">{fmt(detail.openingQuantity)}</span></div>
                <div className="review-line"><span className="rl">Central Stock</span><span className="rv num">{fmt(detail.totalWarehouseQty)}</span></div>
                <div className="review-line"><span className="rl">Minimum Stock</span><span className="rv num">{fmt(detail.minimumStock)}</span></div>
                {/* Available to Dispatch IS Central Stock — everything currently at Head Office is,
                    by definition, available to send to a branch. Purely informational: a dispatch
                    is never blocked by this number (2026-09-07) and Central Stock is allowed to go
                    negative once a dispatch exceeds it — see approveBranchGoodsDispatch. */}
                <div className="review-line"><span className="rl">Available to Dispatch</span><span className="rv num">{fmt(detail.totalWarehouseQty)}</span></div>
                <div className="review-line"><span className="rl">Status</span><span className="rv">
                  {(() => { const s = computeStockStatus(detail.totalWarehouseQty, detail.minimumStock); return <StatusBadge status={s} tone={STOCK_STATUS_TONE[s]} label={s} />; })()}
                </span></div>
                <div className="review-line"><span className="rl">Total Movements</span><span className="rv num">{fmt(detail.totalMovements)}</span></div>
              </div>
              <label className="field-label" style={{ marginTop: 12 }}>Valuation</label>
              <div className="review-block">
                <div className="review-line"><span className="rl">Supplier Price</span><span className="rv num">{supplierPrice ? unitMoney(supplierPrice.unitCost, supplierPrice.currency) : "—"}</span></div>
                <div className="review-line"><span className="rl">Available Quantity</span><span className="rv num">{valuation ? fmt(valuation.available) : "—"}</span></div>
                {valuation && valuation.goodsValue !== undefined && valuation.goodsUnitCost !== undefined && valuation.dispatchTransportValue !== undefined && (
                  <>
                    <div className="review-line"><span className="rl">Goods Unit Cost</span><span className="rv num">{unitMoney(valuation.goodsUnitCost, valuation.currency)}</span></div>
                    <div className="review-line"><span className="rl">Goods Value</span><span className="rv num">{money(valuation.goodsValue, valuation.currency)}</span></div>
                    <div className="review-line"><span className="rl">Dispatch Transport</span><span className="rv num">{valuation.dispatchTransportValue ? money(valuation.dispatchTransportValue, valuation.currency) : "—"}</span></div>
                  </>
                )}
                <div className="review-line"><span className="rl">Inventory Unit Cost</span><span className="rv num">{valuation ? unitMoney(valuation.unitCost, valuation.currency) : "—"}</span></div>
                <div className="review-line"><span className="rl" style={{ fontWeight: 700 }}>Inventory Value</span><span className="rv num" style={{ fontWeight: 700 }}>{valuation ? money(valuation.inventoryValue, valuation.currency) : "—"}</span></div>
                <div className="t-sub" style={{ padding: "4px 0 6px" }}>Inventory Value = Available Quantity × Inventory Unit Cost (Central Stock Price) — the total landed value: Goods Value (supplier price + declaration fee + purchase transport) + Dispatch Transport. Supplier Price is the latest purchase price and is not used for valuation.</div>
              </div>

              <label className="field-label">Central Stock breakdown</label>
              {detail.warehouseBreakdown.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14 }}>No Central Stock location configured.</div>
              ) : (
                <div className="review-block">
                  {detail.warehouseBreakdown.map((w) => (
                    <div className="review-line" key={w.branchId}><span className="rl">{w.branchName}</span><span className="rv num" data-testid="central-breakdown-qty">{fmt(w.available)}</span></div>
                  ))}
                  {detail.openingQuantity > 0 && detail.warehouseBreakdown.length > 0 && <div className="t-sub" style={{ padding: "4px 0 6px" }}>Includes {fmt(detail.openingQuantity)} opening units — the same figure as the Central Stock total and the latest balance in the history below.</div>}
                </div>
              )}

              <label className="field-label">Transaction history</label>
              {historyLoading ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)", padding: "10px 0" }}>Loading…</div>
              ) : history.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)", marginBottom: 14 }}>No transactions recorded yet.</div>
              ) : (
                <>
                  <div className="table-wrap ledger-wrap" style={{ border: "1px solid var(--border)", borderRadius: 10 }}>
                    <table className="ledger-table" data-testid="central-ledger">
                      {/* 2026-11-17 redesign: eight columns — the old Type / Branch / Qty / Notes are folded into Movement / Source and Reference / Details (and stay on the row's hover text). */}
                      <thead><tr>{h("Date", "date")}{h("Movement / Source", "source")}{h("Received", "received", "num")}{h("Dispatched", "dispatched", "num")}{h("Balance", "balance", "num")}{h("Value", "value", "num")}{h("Reference / Details", "reference")}{h("Recorded By", "user")}</tr></thead>
                      <tbody>
                        {sorted.map((row) => {
                          const q = ledgerQuantities(row); const dim = !q.counted && !row.priceChange;
                          const qty = (n: number | null) => n == null ? "—" : <span style={dim ? { opacity: 0.6, fontStyle: "italic" } : undefined} title={dim ? "Not counted in the Central Stock balance" : undefined}>{fmt(n)}</span>;
                          return (
                            <tr key={row.id} title={ledgerRowTitle(row)} style={dim ? { opacity: 0.78 } : undefined}>
                              <td className="t-sub" style={{ whiteSpace: "nowrap" }}>{fmtDate(row.date)}</td>
                              <td className="t-name" style={{ whiteSpace: "normal", minWidth: 170 }}>{ledgerMovement(row)}</td>
                              <td className="num" data-col="received">{qty(q.received)}</td>
                              <td className="num" data-col="dispatched">{qty(q.dispatched)}</td>
                              <td className="num" data-col="balance" style={{ fontWeight: 640 }}>{row.balance != null ? fmt(row.balance) : "—"}</td>
                              <td className="num" data-col="value" style={{ whiteSpace: "nowrap" }}>{row.priceChange
                                ? <>{unitMoney(row.priceChange.previousUnitCost, row.priceChange.currency as "CDF" | "USD")} → <b>{unitMoney(row.priceChange.unitCost, row.priceChange.currency as "CDF" | "USD")}</b></>
                                : row.value != null && row.currency ? `${money(row.value, row.currency as "CDF" | "USD")}${row.exchangeRate ? ` @ ${row.exchangeRate}` : ""}` : "—"}</td>
                              <td className="dot-unit" data-col="details" style={{ whiteSpace: "normal", minWidth: 150 }}>{ledgerDetails(row)}</td>
                              <td className="dot-unit" data-col="by">{row.recordedByName ?? "—"}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <Pagination hasMore={historyHasMore} loading={historyLoadingMore} onLoadMore={loadMoreHistory} />
                </>
              )}
            </>
          )}
        </div>
        <div className="modal-foot"><button className="btn btn-primary" onClick={onClose}>Close</button></div>
      </div>
    </div>
  );
}
