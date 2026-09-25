"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import EmptyState from "@/components/shared/EmptyState";
import StatusBadge from "@/components/shared/StatusBadge";
import { formatLocalDate } from "@/lib/timezone";
import { deleteDriver } from "@/app/actions";
import DriverForm from "./DriverForm";
import { money } from "@/lib/format";
import type { DriverRow } from "@/lib/drivers";

export type { DriverRow };

// A per-currency money cell (2026-09-25): one line per currency the driver has transport in —
// never added across currencies. "—" when the driver has no transport at all.
function MoneyByCurrency({ rows, field, highlight = false }: { rows: DriverRow["transport"]; field: "transportCost" | "paid" | "outstanding"; highlight?: boolean }) {
  if (rows.length === 0) return <>—</>;
  return (
    <>
      {rows.map((t) => (
        <div key={t.currency} style={highlight && t[field] > 0 ? { color: "var(--crit)", fontWeight: 650 } : undefined}>{money(t[field], t.currency)}</div>
      ))}
    </>
  );
}

function RowActions({ row, canEdit }: { row: DriverRow; canEdit: boolean }) {
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      {/* View → THE canonical Driver Profile page (also reached from the Transport page). */}
      <Link href={`/inventory/drivers/${row.id}`} className="icon-btn" title="View driver profile" aria-label="View driver profile"><Icon name="eye" size={15} /></Link>
      {canEdit && <DriverForm driver={row} trigger={<button className="icon-btn" title="Edit" aria-label="Edit"><Icon name="edit" size={15} /></button>} />}
      {canEdit && (
        <button type="button" className="icon-btn" title="Delete driver" aria-label="Delete driver" onClick={() => setConfirmDelete(true)}>
          <Icon name="trash" size={15} />
        </button>
      )}
      {confirmDelete && (
        <ConfirmDeleteModal
          title={`Delete ${row.name}?`}
          description={row.dispatchCount > 0
            ? `${row.name} has been used on ${row.dispatchCount} dispatch${row.dispatchCount === 1 ? "" : "es"}. Those dispatches and their Transport obligations keep the driver's name/number, but they will no longer link to a driver profile or count in per-driver totals — set the driver to Inactive instead to keep the history connected.`
            : "This can't be undone."}
          onClose={() => setConfirmDelete(false)}
          onConfirm={(password) => deleteDriver(row.id, password)}
          onSuccess={() => { setConfirmDelete(false); toast("Driver deleted", row.name); router.refresh(); }}
        />
      )}
    </div>
  );
}

// Driver management (2026-09-14 "add driver to declarer dispatch") — the source list Declarer
// Dispatch's own driver dropdown picks from. Deliberately simple (no opening balance, no
// accounting) — see lib/drivers.ts's own header comment.
// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
// Money sorters read the driver's FIRST currency row (CDF before USD, as foldTransportByDriver
// orders them) — a display ordering aid only, never a cross-currency sum.
const SORTERS = {
  name: (r: DriverRow) => r.name, driverNo: (r: DriverRow) => r.driverNo, dispatches: (r: DriverRow) => r.dispatchCount,
  transport: (r: DriverRow) => r.transport[0]?.transportCost ?? null, paid: (r: DriverRow) => r.transport[0]?.paid ?? null, outstanding: (r: DriverRow) => r.transport[0]?.outstanding ?? null,
  status: (r: DriverRow) => r.status, added: (r: DriverRow) => new Date(r.createdAt).getTime(),
};

export default function DriversTable({ rows, canEdit, canViewTransport = false, tz }: { rows: DriverRow[]; canEdit: boolean; canViewTransport?: boolean; tz: string }) {
  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(rows, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  if (rows.length === 0) {
    return <EmptyState icon="users" title="No drivers yet" description="Add a driver to select them on a Declarer Dispatch." />;
  }
  return (
    <div className="card table-wrap">
      <table>
        <thead><tr>{h("Driver", "name")}{h("Driver No.", "driverNo")}{h("Dispatches", "dispatches", "num")}{canViewTransport && h("Total Transport", "transport", "num")}{canViewTransport && h("Paid", "paid", "num")}{canViewTransport && h("Outstanding", "outstanding", "num")}{h("Status", "status")}{h("Added", "added")}<th></th></tr></thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.id}>
              <td className="t-name"><Link href={`/inventory/drivers/${r.id}`}>{r.name}</Link></td>
              <td className="t-sub">{r.driverNo || "—"}</td>
              <td className="num">{r.dispatchCount}</td>
              {canViewTransport && <td className="num"><MoneyByCurrency rows={r.transport} field="transportCost" /></td>}
              {canViewTransport && <td className="num"><MoneyByCurrency rows={r.transport} field="paid" /></td>}
              {canViewTransport && <td className="num"><MoneyByCurrency rows={r.transport} field="outstanding" highlight /></td>}
              <td><StatusBadge status={r.status} tone={r.status === "Active" ? "approved" : "missing"} /></td>
              <td className="t-sub">{formatLocalDate(r.createdAt, tz)}</td>
              <td><RowActions row={r} canEdit={canEdit} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
