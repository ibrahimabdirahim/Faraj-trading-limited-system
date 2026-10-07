"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useState } from "react";
import Link from "next/link";
import { fmt } from "@/lib/format";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import DeclarerStockGroupModal from "./DeclarerStockGroupModal";
import type { ProductRow } from "@/components/products/ProductsTable";
import type { DeclarerStockGroup } from "@/lib/declarers";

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
  groups, productCatalog, categories, canEdit, canSetPrice = false, tz,
}: {
  groups: DeclarerStockGroup[];
  tz: string;
  productCatalog: ProductRow[]; categories: Option[]; canEdit: boolean; canSetPrice?: boolean;
}) {
  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(groups, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  const [openDeclarerId, setOpenDeclarerId] = useState<string | null>(null);
  const openGroup = groups.find((g) => g.declarerId === openDeclarerId) ?? null;

  return (
    <div className="card">
      <div className="card-head">
        <div><h3>Declarer Stock</h3><div className="sub">Goods purchased but not yet dispatched — each Declarer&apos;s own stock, kept separate</div></div>
        <Link href="/inventory/declarer-dispatch" className="btn"><Icon name="transfer" className="ico" size={15} />Declarer Dispatch →</Link>
      </div>
      {groups.length === 0 ? (
        <div className="empty" style={{ padding: "30px 20px" }}>
          <Icon name="inventory" className="ico" size={34} stroke={1.5} />
          <div>No Declarer Stock right now — every purchase either has no declarer, or has been fully dispatched to Central Stock.</div>
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead><tr>{h("Declarer", "declarer")}{h("Products", "products")}{h("Total Quantity", "quantity", "num")}<th className="num">Stock Value</th>{h("Status", "status")}<th></th></tr></thead>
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
                    {/* Zero reads as "—", not "0 CDF"/"0 USD" — same convention CashFlowPanel's
                        own cell() already uses for a currency this declarer's stock doesn't
                        genuinely carry any value in (e.g. a fully-dispatched or deficit position
                        that nets to exactly zero) — a real nonzero figure always still shows. */}
                    <td className="num" style={{ fontWeight: 640 }}>{[...g.totalValueByCurrency.entries()].filter(([, v]) => v !== 0).map(([cur, v]) => `${fmt(v)} ${cur}`).join(" · ") || "—"}</td>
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
          </table>
        </div>
      )}
      {openGroup && (
        <DeclarerStockGroupModal group={openGroup} productCatalog={productCatalog} categories={categories} canEdit={canEdit} canSetPrice={canSetPrice} onClose={() => setOpenDeclarerId(null)} tz={tz} />
      )}
    </div>
  );
}
