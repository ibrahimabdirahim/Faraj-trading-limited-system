"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { money } from "@/lib/format";
import { aggregateDriverOutstanding, outstandingLabel, outstandingState } from "@/lib/driverOutstanding";
import { foldTransportByDriver, applyDriverOpeningBalance, type TransportPayableRow, type DriverBalanceTotals, type DriverOpeningBalanceRow, type DriverOtherPaymentRow, foldDriverOtherPayments } from "@/lib/transport";
import DriverForm from "@/components/inventory/DriverForm";

export type DriverListEntry = {
  id: string; name: string; driverNo: string; status: string; notes: string;
  // The driver's own opening balance (2026-09-26, edited in the Driver Edit form) — always
  // present on the row the page hands this panel; null = never set.
  openingBalance: DriverOpeningBalanceRow | null;
};

const PAGE_SIZE = 10;

// One driver row = the Managed Driver + their per-currency Outstanding, ALREADY including the
// driver's own Opening Balance (applyDriverOpeningBalance). `totals` holds one entry per currency
// (never blended); a driver with neither transport nor an opening balance has none.
export type DriverListRow = DriverListEntry & { totals: DriverBalanceTotals[] };

// Merges the Managed Drivers list with foldTransportByDriver over the page's ONE canonical row
// set, then folds each driver's own Opening Balance in on top (applyDriverOpeningBalance) — the
// SAME canonical formula (Opening Balance + Transport Costs − Transport Payments) the Driver
// Profile uses. Pure, so it is testable.
export function buildDriverListRows(drivers: DriverListEntry[], rows: TransportPayableRow[], otherPayments: DriverOtherPaymentRow[] = []): DriverListRow[] {
  const totals = foldTransportByDriver(rows);
  const other = foldDriverOtherPayments(otherPayments); // approved "Other" payments only
  return drivers.map((d) => ({ ...d, totals: applyDriverOpeningBalance(totals.filter((t) => t.driverId === d.id), d.openingBalance, d, other) }));
}

// Client-side page window (Transport page "Drivers List"): the drivers list is small and already
// fully loaded with the page (one driver query + the one canonical transport read), so paging
// here is a display window only — no per-page fetch, no extra query.
export function pageWindow(total: number, page: number, size = PAGE_SIZE): { page: number; pages: number; from: number; to: number } {
  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(Math.max(1, page), pages);
  const from = total === 0 ? 0 : (current - 1) * size + 1;
  const to = Math.min(total, current * size);
  return { page: current, pages, from, to };
}

// Outstanding sorts on the driver's FIRST currency row (CDF before USD, as foldTransportByDriver
// orders them) — a display ordering aid only, never a cross-currency sum.
const SORTERS = {
  name: (r: DriverListRow) => r.name, driverNo: (r: DriverListRow) => r.driverNo,
  outstanding: (r: DriverListRow) => r.totals[0]?.outstanding ?? null, status: (r: DriverListRow) => r.status,
};

// The Transport page's "Drivers List" tab (2026-09-25 redesign, default tab): manage drivers and
// see what each is still owed. Driver / Driver No. / Outstanding (one line per currency) /
// Status / View · Edit. View → THE canonical /inventory/drivers/[id]; Add/Edit → the existing
// DriverForm (inventory:edit, `canManageDrivers`) — since 2026-09-26 that same form is also where
// a driver's own Opening Balance is entered/edited (its own dedicated DriverOpeningBalance row,
// completely separate from the COMPANY-WIDE TransportOpeningBalance shown in the Transport Balance
// Summary above, which is never attributed to any individual driver). This table shows the
// RESULT of that — Outstanding already includes it — never a second "Opening Balance" column or
// action here. Reads only what the page hands it; never a query of its own.
export default function DriversListPanel({ drivers, rows, otherPayments = [], canManageDrivers = false }: { drivers: DriverListEntry[]; rows: TransportPayableRow[]; otherPayments?: DriverOtherPaymentRow[]; canManageDrivers?: boolean }) {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);

  const list = useMemo(() => buildDriverListRows(drivers, rows, otherPayments), [drivers, rows, otherPayments]);
  // NET TRANSPORT OUTSTANDING (owner decision 2026-11-19): the signed sum of EVERY driver's balance (all drivers, not just the page / search result) — the same figure the Suppliers → Transport report, the Dashboard and the
  // Faraj General Report show (lib/driverOutstanding.ts). Drivers' perspective: positive = Faraj owes, negative = drivers overpaid (a credit for Faraj). Gross obligations / payments are shown apart from the net.
  const net = useMemo(() => aggregateDriverOutstanding(list.flatMap((r) => r.totals)), [list]);
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return needle ? list.filter((r) => `${r.name} ${r.driverNo}`.toLowerCase().includes(needle)) : list;
  }, [list, q]);
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(filtered, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  const win = pageWindow(sorted.length, page);
  const visible = sorted.slice(win.from ? win.from - 1 : 0, win.to);

  return (
    <div className="card" style={{ padding: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <div className="kpi-ico" style={{ width: 40, height: 40, borderRadius: 12, background: "var(--brand-soft)", color: "var(--brand)" }}><Icon name="truck" size={18} /></div>
          <div><h3 style={{ fontSize: 17, fontWeight: 700, margin: 0 }}>Drivers List</h3></div>
        </div>
        <div style={{ display: "flex", gap: 9, alignItems: "center", flexWrap: "wrap" }}>
          <SearchInput value={q} onChange={(v) => { setQ(v); setPage(1); }} placeholder="Search driver, driver no…" width={240} />
          {canManageDrivers && <DriverForm />}
        </div>
      </div>

      {drivers.length > 0 && (net.CDF.drivers > 0 || net.USD.drivers > 0) && (
        <div data-testid="net-transport-outstanding" style={{ display: "flex", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
          {(["CDF", "USD"] as const).filter((c) => net[c].drivers > 0).map((c) => {
            const t = net[c]; const state = outstandingState(t.net);
            return (
              <div key={c} data-currency={c} style={{ flex: "1 1 280px", border: "1px solid var(--border)", borderRadius: 10, padding: "10px 14px" }}>
                <div className="t-sub">Net Transport Outstanding ({c}) — all {t.drivers} driver{t.drivers === 1 ? "" : "s"}</div>
                <div className="num" data-col="net" style={{ fontSize: 20, fontWeight: 700, color: state === "owed" ? "var(--crit)" : undefined }}>{money(t.net, c)}</div>
                <div className="t-sub" data-col="net-label">{outstandingLabel(t.net)}</div>
                <div className="t-sub" style={{ marginTop: 4 }}>Obligations (incl. opening) {money(t.grossObligations + t.openings, c)} − payments {money(t.grossApprovedPayments + t.otherPayments, c)}. Owed to {t.driversOwed} driver{t.driversOwed === 1 ? "" : "s"}: {money(t.owedTotal, c)}; {t.driversInCredit} overpaid: {money(t.creditTotal, c)}; {t.driversSettled} settled.</div>
              </div>
            );
          })}
        </div>
      )}

      {drivers.length === 0 ? (
        <EmptyState icon="users" title="No drivers yet" description={canManageDrivers ? "Add a driver to select them on a Declarer Dispatch." : "Drivers are added under Inventory → Manage Drivers."} action={canManageDrivers ? <DriverForm /> : undefined} />
      ) : sorted.length === 0 ? (
        <EmptyState icon="search" title="No drivers match this search" action={<button type="button" className="btn" onClick={() => { setQ(""); setPage(1); }}>Reset</button>} />
      ) : (
        <>
          <div className="table-wrap">
            <table>
              <thead><tr>{h("Driver", "name")}{h("Driver No.", "driverNo")}{h("Outstanding", "outstanding", "num")}{h("Status", "status")}<th>Actions</th></tr></thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.id}>
                    <td className="t-name"><Link href={`/inventory/drivers/${r.id}`}>{r.name}</Link></td>
                    <td className="t-sub" style={{ fontFamily: "var(--mono)" }}>{r.driverNo || "—"}</td>
                    {/* One line per currency — CDF and USD are never added together. */}
                    <td className="num">{r.totals.length === 0 ? "—" : r.totals.map((t) => (
                      <div key={t.currency}><div style={t.outstanding > 0 ? { color: "var(--crit)", fontWeight: 650 } : undefined}>{money(t.outstanding, t.currency)}</div><div className="t-sub">{t.outstanding > 0 ? "Faraj owes the driver" : t.outstanding < 0 ? "Driver credit — Faraj has a credit" : "Settled"}</div></div>
                    ))}</td>
                    <td><StatusBadge status={r.status} tone={r.status === "Active" ? "approved" : "missing"} /></td>
                    <td>
                      <div style={{ display: "flex", gap: 4, justifyContent: "flex-end", alignItems: "center" }}>
                        <Link href={`/inventory/drivers/${r.id}`} className="btn"><Icon name="eye" className="ico" size={14} />View</Link>
                        {canManageDrivers && <DriverForm driver={r} trigger={<button type="button" className="btn"><Icon name="edit" className="ico" size={14} />Edit</button>} />}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 12, flexWrap: "wrap", marginTop: 14 }}>
            <div className="t-sub">Showing {win.from} to {win.to} of {sorted.length} driver{sorted.length === 1 ? "" : "s"}</div>
            {win.pages > 1 && (
              <nav aria-label="Drivers pages" style={{ display: "flex", gap: 4, alignItems: "center" }}>
                <button type="button" className="icon-btn" aria-label="Previous page" disabled={win.page === 1} onClick={() => setPage(win.page - 1)}><Icon name="chevronDown" size={15} style={{ transform: "rotate(90deg)" }} /></button>
                {Array.from({ length: win.pages }, (_, i) => i + 1).map((n) => (
                  <button key={n} type="button" className={`btn${n === win.page ? " btn-primary" : ""}`} aria-current={n === win.page ? "page" : undefined} style={{ minWidth: 36, padding: "6px 10px" }} onClick={() => setPage(n)}>{n}</button>
                ))}
                <button type="button" className="icon-btn" aria-label="Next page" disabled={win.page === win.pages} onClick={() => setPage(win.page + 1)}><Icon name="chevronDown" size={15} style={{ transform: "rotate(-90deg)" }} /></button>
              </nav>
            )}
          </div>
        </>
      )}
    </div>
  );
}
