"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import EmptyState from "@/components/shared/EmptyState";
import StatusBadge from "@/components/shared/StatusBadge";
import { formatLocalDate } from "@/lib/timezone";
import { deleteDriver } from "@/app/actions";
import DriverForm from "./DriverForm";
import DriverDetailModal from "./DriverDetailModal";

export type DriverRow = { id: string; name: string; driverNo: string; status: string; notes: string; createdAt: Date; dispatchCount: number };

function RowActions({ row, canEdit }: { row: DriverRow; canEdit: boolean }) {
  const router = useRouter();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [viewing, setViewing] = useState(false);
  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      <button type="button" className="icon-btn" title="View" aria-label="View" onClick={() => setViewing(true)}><Icon name="eye" size={15} /></button>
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
            ? `${row.name} has been used on ${row.dispatchCount} dispatch${row.dispatchCount === 1 ? "" : "es"} — those records already keep their own copy of the driver's name/number, so deleting is safe and won't change any dispatch history.`
            : "This can't be undone."}
          onClose={() => setConfirmDelete(false)}
          onConfirm={(password) => deleteDriver(row.id, password)}
          onSuccess={() => { setConfirmDelete(false); toast("Driver deleted", row.name); router.refresh(); }}
        />
      )}
      {viewing && <DriverDetailModal driver={row} onClose={() => setViewing(false)} />}
    </div>
  );
}

// Driver management (2026-09-14 "add driver to declarer dispatch") — the source list Declarer
// Dispatch's own driver dropdown picks from. Deliberately simple (no opening balance, no
// accounting) — see lib/drivers.ts's own header comment.
// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
const SORTERS = {
  name: (r: DriverRow) => r.name, driverNo: (r: DriverRow) => r.driverNo, dispatches: (r: DriverRow) => r.dispatchCount,
  status: (r: DriverRow) => r.status, added: (r: DriverRow) => new Date(r.createdAt).getTime(),
};

export default function DriversTable({ rows, canEdit, tz }: { rows: DriverRow[]; canEdit: boolean; tz: string }) {
  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(rows, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  if (rows.length === 0) {
    return <EmptyState icon="users" title="No drivers yet" description="Add a driver to select them on a Declarer Dispatch." />;
  }
  return (
    <div className="card table-wrap">
      <table>
        <thead><tr>{h("Driver", "name")}{h("Driver No.", "driverNo")}{h("Dispatches", "dispatches", "num")}{h("Status", "status")}{h("Added", "added")}<th></th></tr></thead>
        <tbody>
          {sorted.map((r) => (
            <tr key={r.id}>
              <td className="t-name">{r.name}</td>
              <td className="t-sub">{r.driverNo || "—"}</td>
              <td className="num">{r.dispatchCount}</td>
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
