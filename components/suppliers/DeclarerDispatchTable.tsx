"use client";
import { useMemo, useState } from "react";
import SortableHeader from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { declarerDispatchSorters } from "@/lib/declarerDispatchSort";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import EmptyState from "@/components/shared/EmptyState";
import StatusBadge from "@/components/shared/StatusBadge";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { fmt, fmtDate, money } from "@/lib/format";
import { declarerDispatchTotals, formatMoneyByCurrency, type DeclarerDispatchTotals } from "@/lib/declarerDispatchTotals";
import { approveDeclarerDispatch, unapproveDeclarerDispatch, deleteDeclarerDispatch } from "@/app/actions";
import DeclarerDispatchForm from "./DeclarerDispatchForm";
import DeclarerDispatchDetailModal from "./DeclarerDispatchDetailModal";
import RecordTransportForm from "./RecordTransportForm";
import type { ExistingTransport } from "./TransportSection";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

export type DeclarerDispatchRow = {
  id: string; date: string; arrivalDate: string | null; reference: string;
  declarerId: string; declarerName: string; driverId: string | null; driverName: string; driverNo: string;
  advanceAmount: number; advanceCurrency: string;
  status: string; locked: boolean; notes: string; transports: ExistingTransport[];
  // DeclarerDispatch.exchangeRate — the company rate captured at approval (null before approval or for
  // a legacy dispatch); the rate Central Stock values this dispatch's cross-currency transport at.
  exchangeRate: number | null;
  lines: { productId: string; productName: string; quantity: number; unitCost: number; currency: string; transportCost?: number }[];
};

type Declarer = { id: string; name: string };
type Driver = { id: string; name: string; driverNo: string; status: string; notes: string };

function RowActions({ row, declarers, drivers, canApprove, canEdit, canDelete, canCreateTransport, currentRate, tz }: {
  row: DeclarerDispatchRow; declarers: Declarer[]; drivers: Driver[]; canApprove: boolean; canEdit: boolean; canDelete: boolean; canCreateTransport: boolean; currentRate?: number | null; tz: string;
}) {
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [viewing, setViewing] = useState(false);
  const [busy, setBusy] = useState(false);

  async function doApprove() {
    setBusy(true);
    try {
      const res = await approveDeclarerDispatch(row.id);
      if (res.ok) { toast("Declarer dispatch approved", `${row.declarerName} → now counts toward Central Stock`); router.refresh(); }
      else toast("Could not approve", res.error, "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not approve", "Something went wrong. Please try again.", "err");
    } finally { setBusy(false); }
  }

  async function doUnapprove() {
    setBusy(true);
    try {
      const res = await unapproveDeclarerDispatch(row.id);
      if (res.ok) { toast("Declarer dispatch unapproved", row.declarerName); router.refresh(); }
      else toast("Could not unapprove", res.error, "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not unapprove", "Something went wrong. Please try again.", "err");
    } finally { setBusy(false); }
  }

  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      <button className="icon-btn" title="View" aria-label="View" onClick={() => setViewing(true)}><Icon name="eye" size={15} /></button>
      {canEdit && row.locked && !canApprove && (
        <button className="icon-btn" disabled aria-disabled="true" title="Editing an approved dispatch requires both Inventory: Edit and Inventory: Approve permissions. Ask an inventory approver to make this change." aria-label="Edit unavailable — approved dispatch"><Icon name="lock" size={15} /></button>
      )}
      {canEdit && (!row.locked || canApprove) && (
        <DeclarerDispatchForm
          declarers={declarers}
          drivers={drivers}
          tz={tz}
          dispatch={{ id: row.id, declarerId: row.declarerId, driverId: row.driverId, date: row.date, arrivalDate: row.arrivalDate, reference: row.reference, notes: row.notes, exchangeRate: row.exchangeRate, approved: row.locked, lines: row.lines, transports: row.transports }}
          canRecordTransport={canCreateTransport}
          currentRate={currentRate}
          trigger={<button className="icon-btn" title="Edit" aria-label="Edit"><Icon name="edit" size={15} /></button>}
        />
      )}
      {canCreateTransport && (
        <RecordTransportForm
          dispatchId={row.id} defaultCurrency="CDF" tz={tz}
          lines={row.lines}
          driver={{ driverName: row.driverName, driverNo: row.driverNo, advanceAmount: row.advanceAmount, advanceCurrency: row.advanceCurrency, dispatchDate: row.date, arrivalDate: row.arrivalDate }}
        />
      )}
      {row.status === "pending" && canApprove && <button className="icon-btn" title="Approve" aria-label="Approve" disabled={busy} onClick={doApprove}><Icon name="check" size={15} /></button>}
      {row.locked && canApprove && <button className="icon-btn" title="Unapprove to edit/void" aria-label="Unapprove" disabled={busy} onClick={doUnapprove}><Icon name="unlock" size={15} /></button>}
      {!row.locked && canDelete && <button className="icon-btn" title="Void" aria-label="Void" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} /></button>}
      {confirmDelete && (
        <ConfirmDeleteModal
          title="Void this declarer dispatch?"
          description={`This removes the record and restores ${row.declarerName}'s Declarer Stock — the goods never reached Central Stock.`}
          confirmLabel="Void Dispatch"
          onClose={() => setConfirmDelete(false)}
          onConfirm={(password) => deleteDeclarerDispatch(row.id, password)}
          onSuccess={() => { setConfirmDelete(false); toast("Declarer dispatch voided", row.declarerName); router.refresh(); }}
        />
      )}
      {viewing && <DeclarerDispatchDetailModal row={row} currentRate={currentRate ?? null} onClose={() => setViewing(false)} />}
    </div>
  );
}

// Goods Value / Transport / Total (2026-10-07) all come from the ONE saved-dispatch read model
// (lib/declarerDispatchTotals.ts): every line's own quantity × unitCost grouped by the currency it
// was actually snapshotted in, the dispatch's stored line transport (= its one Transport payable),
// and their sum with the transport expressed exactly as Central Stock capitalises it — the SAME
// figures the Detail modal and the print document show, never a second valuation formula.
export function savedDispatchTotals(row: Pick<DeclarerDispatchRow, "lines" | "transports" | "exchangeRate">, currentRate: number | null | undefined): DeclarerDispatchTotals {
  return declarerDispatchTotals({
    lines: row.lines,
    transportCurrency: row.transports.find((t) => t.lineAllocated)?.currency ?? row.transports[0]?.currency ?? null,
    exchangeRate: row.exchangeRate,
  }, currentRate);
}
const moneyList = (list: DeclarerDispatchTotals["goods"]) => formatMoneyByCurrency(list, money);
// Secondary line under a converted Total: which rate the transport was expressed at — the one
// captured on the dispatch at approval, or (legacy dispatch, no captured rate) the current company rate.
export function totalRateNote(t: DeclarerDispatchTotals): string | null {
  if (!t.rate) return null;
  if (!t.total) return "transport can't be expressed in the goods currency — no exchange rate";
  if (!t.converted) return null;
  return `transport at ${fmt(t.rate.value)} FC/$ (${t.rate.source === "captured" ? "rate captured at approval" : "current rate — none captured"})`;
}

export default function DeclarerDispatchTable({ rows, declarers, drivers, canApprove, canEdit, canDelete, canCreateTransport, currentRate, tz }: {
  rows: DeclarerDispatchRow[]; declarers: Declarer[]; drivers: Driver[]; canApprove: boolean; canEdit: boolean; canDelete: boolean; canCreateTransport: boolean; currentRate?: number | null; tz: string;
}) {
  // Display order only — the same canonical hook + header every other sortable table uses. No
  // initial sort: the page keeps the server's own order (date, newest first) until a header is
  // clicked; the first click on a column is ascending, the next descending. Ties keep their
  // existing order and empty values sort last in both directions (see sortRows).
  const sorters = useMemo(() => declarerDispatchSorters(currentRate ?? null), [currentRate]);
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(rows, sorters);
  const onSort = (k: string) => toggleSort(k as keyof typeof sorters);

  if (rows.length === 0) {
    return <EmptyState icon="transfer" title="No declarer dispatches yet" description="Move goods from Declarer Stock into Central Stock once they clear customs." />;
  }
  return (
    <div className="card table-wrap">
      <table>
        <thead><tr>
          <SortableHeader label="Date" sortKey="date" activeKey={sortKey} dir={sortDir} onSort={onSort} />
          <SortableHeader label="Reference" sortKey="reference" activeKey={sortKey} dir={sortDir} onSort={onSort} />
          <SortableHeader label="Declarer" sortKey="declarer" activeKey={sortKey} dir={sortDir} onSort={onSort} />
          <SortableHeader label="Driver" sortKey="driver" activeKey={sortKey} dir={sortDir} onSort={onSort} />
          <SortableHeader label="Products" sortKey="products" activeKey={sortKey} dir={sortDir} onSort={onSort} />
          <SortableHeader label="Goods Value" sortKey="goodsValue" activeKey={sortKey} dir={sortDir} onSort={onSort} className="num" />
          <SortableHeader label="Transport" sortKey="transport" activeKey={sortKey} dir={sortDir} onSort={onSort} className="num" />
          <SortableHeader label="Total" sortKey="total" activeKey={sortKey} dir={sortDir} onSort={onSort} className="num" />
          <SortableHeader label="Destination" sortKey="destination" activeKey={sortKey} dir={sortDir} onSort={onSort} />
          <SortableHeader label="Status" sortKey="status" activeKey={sortKey} dir={sortDir} onSort={onSort} />
          <th></th>
        </tr></thead>
        <tbody>
          {sorted.map((r) => { const t = savedDispatchTotals(r, currentRate); const note = totalRateNote(t); return (
            <tr key={r.id}>
              <td className="num">{fmtDate(r.date)}</td>
              <td className="t-sub">{r.reference || "—"}</td>
              <td className="t-name">{r.declarerName}</td>
              <td className="t-sub">{r.driverName || "—"}{r.driverNo ? ` (${r.driverNo})` : ""}</td>
              <td className="t-sub">{r.lines.map((l) => `${l.productName} ×${fmt(l.quantity)}`).join(", ")}</td>
              <td className="num" style={{ fontWeight: 600 }}>{moneyList(t.goods)}</td>
              {/* The dispatch's own transport as recorded (its one Transport payable) — "—" only when the dispatch genuinely carries none. */}
              <td className="num">{t.transport ? money(t.transport.amount, t.transport.currency) : <span className="t-sub">—</span>}</td>
              <td className="num" style={{ fontWeight: 640 }}>
                {t.total ? moneyList(t.total) : <span className="t-sub" title={note ?? undefined}>—</span>}
                {t.total && note && <div className="t-sub" style={{ fontWeight: 400 }}>{note}</div>}
              </td>
              <td className="t-sub">Central Stock</td>
              <td><StatusBadge status={r.status} tone={r.status === "approved" ? "locked" : "pending"} label={r.status === "approved" ? "Approved" : "Pending"} /></td>
              <td><RowActions row={r} declarers={declarers} drivers={drivers} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} canCreateTransport={canCreateTransport} currentRate={currentRate} tz={tz} /></td>
            </tr>
          ); })}
        </tbody>
      </table>
    </div>
  );
}
