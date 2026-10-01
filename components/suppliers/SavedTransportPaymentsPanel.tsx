"use client";
import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import EmptyState from "@/components/shared/EmptyState";
import SearchInput from "@/components/shared/SearchInput";
import EntityFilter from "@/components/shared/EntityFilter";
import ExportToolbar from "@/components/shared/ExportToolbar";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { toast } from "@/lib/toast";
import { fmtDate, money } from "@/lib/format";
import { splitSavedTransportPayments, transportNumber, transportPaymentNumber, type SavedTransportPayment, type TransportPayableRow } from "@/lib/transport";
import { approveTransportPayment, unapproveTransportPayment, deleteTransportPayment } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import PayTransportButton from "./PayTransportButton";
import RecordTransportPaymentForm from "./RecordTransportPaymentForm";
import TransportDetailModal from "./TransportDetailModal";
import type { DriverListEntry } from "./DriversListPanel";

// The Transport Transactions tab's saved-payment table (2026-10-01) — a deliberate copy of the saved
// Supplier Payments workflow (PaymentsTable.tsx): ONE table holding every saved payment, pending and
// approved together, each with the same Approved/Pending badge and the same per-row actions:
//   pending  → View · Edit · Approve · Delete
//   approved → View · Unlock (unapprove; returns it to Pending so it must be approved again)
// Only SAVED PAYMENTS are listed — no obligation, unpaid cost or other transport record. Every action
// calls a server action that re-checks permission and status itself; the buttons hidden here are a
// convenience, never the gate. Data is the one getTransportPayableRows read (splitSavedTransportPayments).
function RowActions({ p, canEdit, canApprove, canDelete, onView, tz }: { p: SavedTransportPayment; canEdit: boolean; canApprove: boolean; canDelete: boolean; onView: () => void; tz: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const cur = p.transportCurrency as "CDF" | "USD";

  async function run(fn: () => Promise<{ ok: boolean; error?: string }>, okTitle: string, errTitle: string) {
    setBusy(true);
    try {
      const res = await fn();
      if (!res.ok) { toast(errTitle, res.error ?? "Please try again.", "err"); return; }
      toast(okTitle, `${p.transporterName} · ${money(p.amount, cur)}`);
      router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast(errTitle, "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "flex", gap: 4, justifyContent: "flex-end" }}>
      <button type="button" className="icon-btn" title="View details" aria-label="View details" onClick={onView}><Icon name="eye" size={15} /></button>
      {!p.locked && canEdit && (
        <RecordTransportPaymentForm
          transportId={p.transportId} transportSeq={p.transportSeq} transporterName={p.transporterName} driverName={p.driverName} transportCost={p.transportAmount}
          paidSoFar={0} currency={cur} outstanding={p.transportRoom + p.amount} tz={tz}
          payment={{ id: p.id, version: p.version, amount: p.amount, date: p.date, method: p.method, referenceNumber: p.referenceNumber, notes: p.notes }}
        />
      )}
      {p.status === "pending" && canApprove && (
        <button type="button" className="icon-btn" title="Approve" aria-label="Approve" disabled={busy} onClick={() => run(() => approveTransportPayment(p.id), "Transport payment approved", "Could not approve")}><Icon name="check" size={15} /></button>
      )}
      {p.locked ? (
        canEdit && <button type="button" className="icon-btn" title="Unapprove to edit/delete" aria-label="Unapprove" disabled={busy} onClick={() => run(() => unapproveTransportPayment(p.id), "Transport payment unapproved — back to pending", "Could not unapprove")}><Icon name="unlock" size={15} /></button>
      ) : (
        canDelete && <button type="button" className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} /></button>
      )}
      {confirmDelete && (
        <ConfirmDeleteModal
          title="Delete this transport payment?"
          description="This payment is still pending, so no balance or Available Cash has moved. Deleting it can't be undone."
          onClose={() => setConfirmDelete(false)}
          onConfirm={(password) => deleteTransportPayment(p.id, password)}
          onSuccess={() => { setConfirmDelete(false); toast("Transport payment deleted", p.transporterName); router.refresh(); }}
        />
      )}
    </div>
  );
}

const PAY_FILTERS = { q: "", from: "", to: "", status: "all" };

export default function SavedTransportPaymentsPanel({ rows, drivers, canCreate, canEdit, canApprove, canDelete, canExport = false, tz }: {
  rows: TransportPayableRow[]; drivers: DriverListEntry[]; canCreate: boolean; canEdit: boolean; canApprove: boolean; canDelete: boolean; canExport?: boolean; tz: string;
}) {
  const { all } = useMemo(() => splitSavedTransportPayments(rows), [rows]);
  const [detailFor, setDetailFor] = useState<string | null>(null);
  const [{ q, from, to, status }, setFilterState] = useState(PAY_FILTERS);
  const setFilter = (k: keyof typeof PAY_FILTERS, v: string) => setFilterState((f) => ({ ...f, [k]: v }));
  const filtered = useMemo(() => all.filter((p) => {
    if (q && !`${p.transporterName} ${p.driverName ?? ""} ${p.referenceNumber} ${p.method} ${p.status} ${transportNumber(p.transportSeq)} ${transportPaymentNumber(p.seq)} ${p.sourceLabel} ${p.createdByName}`.toLowerCase().includes(q.toLowerCase())) return false;
    if (status !== "all" && p.status !== status) return false;
    // Plain "YYYY-MM-DD" string comparison, applied to pending and approved alike.
    if (from && p.date < from) return false;
    if (to && p.date > to) return false;
    return true;
  }), [all, q, from, to, status]);
  const pendingCount = useMemo(() => all.filter((p) => p.status === "pending").length, [all]);
  // Per-currency totals, kept apart: approved is what has actually been paid; pending is waiting for
  // approval and has moved nothing. Never summed together, never mixed across currencies.
  const totals = useMemo(() => {
    const m = new Map<string, { approved: number; pending: number }>();
    for (const p of filtered) {
      const t = m.get(p.transportCurrency) ?? { approved: 0, pending: 0 };
      t[p.status] += p.amount; m.set(p.transportCurrency, t);
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [filtered]);
  const active = !!(q || from || to || status !== "all");
  const reset = () => setFilterState(PAY_FILTERS);

  const exportColumns = ["Payment #", "Date", "Driver / Transporter", "Transport #", "Amount", "Currency", "Method", "Reference", "Status", "User"];
  const exportRows = filtered.map((p) => [transportPaymentNumber(p.seq), fmtDate(p.date), p.transporterName, transportNumber(p.transportSeq), p.amount, p.transportCurrency, p.method, p.referenceNumber || "—", p.status === "approved" ? "Approved" : "Pending", p.createdByName]);

  return (
    <div className="card" style={{ padding: 16, marginBottom: 16 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, flexWrap: "wrap", marginBottom: 14 }}>
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          <div className="kpi-ico" style={{ width: 40, height: 40, borderRadius: 12, background: "var(--brand-soft)", color: "var(--brand)" }}><Icon name="coins" size={18} /></div>
          <div>
            <h3 style={{ fontSize: 17, fontWeight: 700, margin: 0 }}>Transport Transactions</h3>
            <div className="sub" style={{ fontSize: 12.5, color: "var(--muted)" }}>
              Saved transport payments
              {pendingCount > 0 && <> · <button type="button" className="link-btn" style={{ background: "none", border: 0, padding: 0, color: "var(--warn, var(--brand))", fontWeight: 650, cursor: "pointer" }} onClick={() => setFilter("status", "pending")}>{pendingCount} pending approval</button></>}
            </div>
          </div>
        </div>
        {canCreate && <PayTransportButton drivers={drivers} rows={rows} tz={tz} />}
      </div>

      {all.length === 0 ? (
        <EmptyState icon="coins" title="No transport payments yet" description="Use Pay Transport to save a payment. It waits for approval, then counts once approved." />
      ) : (
        <>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end", marginBottom: 14 }}>
            <div className="fg" style={{ minWidth: 220 }}><label className="field-label">Search</label><SearchInput value={q} onChange={(v) => setFilter("q", v)} placeholder="Search driver, transport, reference…" /></div>
            <div className="fg" style={{ minWidth: 140 }}><label className="field-label">Start date</label><input type="date" className="field" value={from} onChange={(e) => setFilter("from", e.target.value)} /></div>
            <div className="fg" style={{ minWidth: 140 }}><label className="field-label">End date</label><input type="date" className="field" value={to} onChange={(e) => setFilter("to", e.target.value)} /></div>
            <div className="fg" style={{ minWidth: 140 }}><label className="field-label">Status</label>
              <EntityFilter value={status} onChange={(v) => setFilter("status", v)} allLabel="Any status" options={[{ value: "approved", label: "Approved" }, { value: "pending", label: "Pending" }]} />
            </div>
            {active && <button type="button" className="btn" onClick={reset}><Icon name="x" size={14} className="ico" />Reset filters</button>}
            {canExport && <ExportToolbar filename="transport-payments" title="Transport Payments" columns={exportColumns} rows={exportRows} />}
          </div>
          {filtered.length === 0 ? (
            <EmptyState icon="coins" title="No payments match these filters" action={<button type="button" className="btn" onClick={reset}>Reset filters</button>} />
          ) : (
            <div className="card table-wrap">
              <table>
                <thead><tr><th>Payment #</th><th>Date</th><th>Driver / Transporter</th><th>Transport #</th><th className="num">Amount</th><th>Method</th><th>Reference</th><th>Status</th><th>User</th><th></th></tr></thead>
                <tbody>
                  {filtered.map((p) => (
                    <tr key={p.id}>
                      <td className="t-sub">{transportPaymentNumber(p.seq)}</td>
                      <td className="num">{fmtDate(p.date)}</td>
                      <td className="t-name">{p.transporterName}</td>
                      <td className="t-sub" style={{ fontFamily: "var(--mono)" }}>{transportNumber(p.transportSeq)}</td>
                      <td className="num">{money(p.amount, p.transportCurrency as "CDF" | "USD")}</td>
                      <td className="t-sub">{p.method}</td>
                      <td className="t-sub">{p.referenceNumber || "—"}</td>
                      <td><StatusBadge status={p.status} tone={p.status === "approved" ? "locked" : "pending"} label={p.status === "approved" ? "Approved" : "Pending"} /></td>
                      <td className="t-sub">{p.createdByName}</td>
                      <td><RowActions p={p} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} onView={() => setDetailFor(p.transportId)} tz={tz} /></td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  {totals.map(([cur, t]) => (
                    <tr key={cur} className="report-totals-row">
                      <td colSpan={4}>{totals.length > 1 ? `TOTAL (${cur})` : "TOTAL"} — approved{t.pending > 0 ? " · pending (not yet counted)" : ""}</td>
                      <td className="num"><div>{money(t.approved, cur as "CDF" | "USD")}</div>{t.pending > 0 && <div className="t-sub">{money(t.pending, cur as "CDF" | "USD")} pending</div>}</td>
                      <td colSpan={5}></td>
                    </tr>
                  ))}
                </tfoot>
              </table>
            </div>
          )}
        </>
      )}
      {detailFor && <TransportDetailModal transportId={detailFor} canPay={canCreate} canDelete={canDelete} tz={tz} onClose={() => setDetailFor(null)} />}
    </div>
  );
}
