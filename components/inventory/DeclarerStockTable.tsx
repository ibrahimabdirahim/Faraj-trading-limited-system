"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useState } from "react";
import Link from "next/link";
import { fmt, money } from "@/lib/format";
import CurrencySelect from "@/components/shared/CurrencySelect";
import { valuationCell } from "@/lib/declarerStockCost";
import type { CurrencyCode } from "@/lib/currencyOptions";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import DeclarerStockGroupModal from "./DeclarerStockGroupModal";
import DeclarerStockAdjustmentForm from "./DeclarerStockAdjustmentForm";
import type { ProductOption } from "@/components/shared/ProductQuickEntry";
import type { ProductRow } from "@/components/products/ProductsTable";
import type { DeclarerStockGroup } from "@/lib/declarers";
import { formatLocalDate, formatLocalTime } from "@/lib/timezone";

type Option = { id: string; name: string };

// 2026-09-14 "Declarer Stock — compact grouped view" — the main Inventory page now shows exactly
// ONE summary row per Declarer (name, product count, total quantity, total stock value, overall
// status, "View All"), never every declarer's full product list expanded at once — keeps the page
// short regardless of how many declarers or products exist. "View All" opens
// DeclarerStockGroupModal with that ONE declarer's complete product breakdown (same table this
// component itself used to render inline before this redesign — only WHERE it renders moved).
// `groups` comes straight from getDeclarerStockByDeclarer (lib/declarers.ts) — the SAME
// per-declarer weighted-average calculation the Declarer Dispatch form and the Declarer Stock
// Report already use; the summary row's own totals are a plain sum of that declarer's OWN rows —
// never a second calculation, and never combined with any other declarer's figures.
// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
const SORTERS = {
  declarer: (g: DeclarerStockGroup) => g.declarerName, products: (g: DeclarerStockGroup) => g.rows.length, quantity: (g: DeclarerStockGroup) => g.totalQuantity,
  status: (g: DeclarerStockGroup) => (g.rows.some((r) => r.deficit) ? "deficit" : "active"),
};

export default function DeclarerStockTable({
  groups, productCatalog, categories, canEdit, canSetPrice = false, tz, defaultCurrency = "CDF", adjustment, asOf,
}: {
  groups: DeclarerStockGroup[];
  // The moment this page's stock position was read (server render time) — shown so this total can be compared with any other screen's total for the SAME position.
  asOf?: string;
  // Declarer Stock Adjustment (2026-11-02): present only for a user who may adjust stock (inventory:edit)
  adjustment?: { declarers: { id: string; name: string }[]; products: ProductOption[] };
  tz: string;
  productCatalog: ProductRow[]; categories: Option[]; canEdit: boolean; canSetPrice?: boolean;
  // DISPLAY CURRENCY (2026-10-19 "currency selector"): the initial selection is the company's
  // Primary currency (Settings → primaryCurrency, the one app-wide currency preference). The
  // selection is view state only — never persisted, never sent anywhere; it changes which of the
  // two per-currency valuations each group already carries (group.valueIn) is shown, nothing else.
  defaultCurrency?: CurrencyCode;
}) {
  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(groups, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  const [openDeclarerId, setOpenDeclarerId] = useState<string | null>(null);
  const [currency, setCurrency] = useState<CurrencyCode>(defaultCurrency);
  const openGroup = groups.find((g) => g.declarerId === openDeclarerId) ?? null;
  // Total row: only COMPLETE valuations in the selected currency are summed (an incomplete one would
  // misrepresent the total as smaller than it is) — and the row says how many declarers it covers.
  const valued = groups.filter((g) => g.valueIn[currency].complete);
  const total = valued.reduce((a, g) => a + g.valueIn[currency].total, 0) + 0;
  const convertedPart = valued.reduce((a, g) => a + g.valueIn[currency].converted, 0) + 0;
  const estimatedPart = valued.reduce((a, g) => a + g.valueIn[currency].estimated, 0) + 0; // at the CURRENT company rate (no recorded rate) — owner decision 2026-10-20
  const totalQuantity = groups.reduce((a, g) => a + g.totalQuantity, 0);

  return (
    <div className="card">
      <div className="card-head">
        <div><h3>Declarer Stock</h3><div className="sub">Goods purchased but not yet dispatched to Central Stock{asOf ? <> · <span data-testid="declarer-stock-as-of">live position as of {formatLocalDate(asOf, tz)} {formatLocalTime(asOf, tz, { withZone: true })}</span></> : null}</div></div>
        <div className="card-head-actions">
          <CurrencySelect value={currency} onChange={setCurrency} id="declarer-stock-currency" />
          {adjustment && <DeclarerStockAdjustmentForm declarers={adjustment.declarers} products={adjustment.products} tz={tz} />}
          <Link href="/inventory/declarer-adjustments" className="btn"><Icon name="history" className="ico" size={15} />Adjustment History</Link>
          <Link href="/inventory/declarer-dispatch" className="btn"><Icon name="transfer" className="ico" size={15} />Declarer Dispatch →</Link>
        </div>
      </div>
      {groups.length === 0 ? (
        <div className="empty" style={{ padding: "30px 20px" }}>
          <Icon name="inventory" className="ico" size={34} stroke={1.5} />
          <div>No Declarer Stock right now.</div>
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr>{h("Declarer", "declarer")}{h("Products", "products")}{h("Total Quantity", "quantity", "num")}<th className="num">Stock Value ({currency})</th>{h("Status", "status")}<th></th></tr></thead>
            <tbody>
              {sorted.map((g) => {
                // A declarer's OVERALL status is "Deficit" the moment any one of its own products
                // is in deficit (never derived from another declarer's rows) — otherwise "Active",
                // matching the two states this summary row is meant to surface at a glance; the
                // full per-product Status column (Active/Low/Deficit) is still all there in the
                // "View All" detail.
                const hasDeficit = g.rows.some((r) => r.deficit);
                return (
                  <tr key={g.declarerId}>
                    <td className="t-name">{g.declarerName}</td>
                    <td className="t-sub">{g.rows.length} product{g.rows.length === 1 ? "" : "s"}</td>
                    <td className="num" style={hasDeficit ? { color: "var(--crit)", fontWeight: 700 } : undefined}>{fmt(g.totalQuantity)}{hasDeficit ? " units (Deficit)" : " units"}</td>
                    {/* ONE currency per cell (2026-10-19): the selected currency's valuation of this
                        declarer — exact for pools in that currency, other-currency pools at the
                        exchange rates RECORDED ON THEIR PURCHASES (noted), "—" when a pool can't be
                        expressed because a line has no recorded rate (never a partial figure, never
                        the other currency's number, never the company's current rate). A genuine
                        net-zero shows as a real 0, distinct from a missing valuation. */}
                    {(() => { const c = valuationCell(g.valueIn[currency], money); return (
                      <td className="num" style={{ fontWeight: 640 }} title={c.note ?? undefined} data-missing={c.missing || undefined}>
                        {c.text}{c.missing && <span className="valuation-note">no valuation in {currency}</span>}
                      </td>
                    ); })()}
                    <td>{hasDeficit ? <StatusBadge status="Deficit" tone="missing" /> : <StatusBadge status="Active" tone="approved" />}</td>
                    <td style={{ textAlign: "right" }}>
                      <button type="button" className="btn" style={{ padding: "5px 12px", fontSize: 12 }} onClick={() => setOpenDeclarerId(g.declarerId)}>
                        View All →
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot><tr className="report-totals-row">
              <td>Total ({currency})</td>
              <td className="t-sub">{valued.length === groups.length ? `${groups.length} declarer${groups.length === 1 ? "" : "s"}` : `${valued.length} of ${groups.length} declarers valued`}</td>
              <td className="num">{fmt(totalQuantity)} units</td>
              {/* Sum of the COMPLETE valuations only, in the selected currency; "—" when none can be expressed. */}
              <td className="num" style={{ fontWeight: 700 }} title={valued.length < groups.length ? `${groups.length - valued.length} declarer${groups.length - valued.length === 1 ? "" : "s"} without a valuation in ${currency} (a ${currency === "USD" ? "CDF" : "USD"} pool with no recorded purchase exchange rate) — not counted` : convertedPart !== 0 ? `includes ${money(convertedPart, currency)} converted at the recorded purchase exchange rates` : undefined}>
                {valued.length === 0 ? "—" : money(total, currency)}
                {valued.length > 0 && valued.length < groups.length && <span className="valuation-note">{groups.length - valued.length} not valued in {currency}</span>}
                {valued.length > 0 && estimatedPart !== 0 && <span className="valuation-note">incl. {money(estimatedPart, currency)} estimated</span>}
              </td>
              <td colSpan={2}></td>
            </tr></tfoot>
          </table>
        </div>
      )}
      {openGroup && (
        <DeclarerStockGroupModal group={openGroup} currency={currency} productCatalog={productCatalog} categories={categories} canEdit={canEdit} canSetPrice={canSetPrice} onClose={() => setOpenDeclarerId(null)} tz={tz} />
      )}
    </div>
  );
}
