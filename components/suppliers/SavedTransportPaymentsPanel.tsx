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
import { splitSavedTransportPayments, transportNumber, transportPaymentNumber, driverPaymentNumber, type SavedTransportPayment, type TransportPayableRow, type DriverOtherPaymentRow } from "@/lib/transport";
import { approveTransportPayment, unapproveTransportPayment, deleteTransportPayment, approveDriverPayment, unapproveDriverPayment, deleteDriverPayment } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import PayTransportButton from "./PayTransportButton";
import RecordTransportPaymentForm from "./RecordTransportPaymentForm";
import TransportDetailModal from "./TransportDetailModal";
import EditDriverPaymentButton from "./EditDriverPaymentButton";
import { rateText, usdEquivalentText, transportRateCells, TRANSPORT_RATE_COLUMNS } from "@/lib/transportRate";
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
          paidSoFar={p.transportPaid} currency={cur} outstanding={p.transportRoom + p.amount} tz={tz}
          payment={{ id: p.id, version: p.version, amount: p.amount, date: p.date, method: p.method, referenceNumber: p.referenceNumber, notes: p.notes, charges: p.charges, branchId: p.branchId ?? null, exchangeRate: p.exchangeRate ?? null }}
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

// Row actions for an "Other" payment to a driver (no dispatch behind it): same lifecycle as above —
// pending → Edit · Approve · Delete; approved → Unlock. The server actions re-check permission and status.
function OtherRowActions({ p, canEdit, canApprove, canDelete, tz }: { p: DriverOtherPaymentRow; canEdit: boolean; canApprove: boolean; canDelete: boolean; tz: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  async function run(fn: () => Promise<{ ok: boolean; error?: string }>, okTitle: string, errTitle: string) {
    setBusy(true);
    try {
      const res = await fn();
      if (!res.ok) { toast(errTitle, res.error ?? "Please try again.", "err"); return; }
      toast(okTitle, `${p.driverName} · ${money(p.amount, p.currency)}`);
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
      {!p.locked && canEdit && <EditDriverPaymentButton payment={p} tz={tz} />}
      {p.status === "pending" && canApprove && (
        <button type="button" className="icon-btn" title="Approve" aria-label="Approve" disabled={busy} onClick={() => run(() => approveDriverPayment(p.id), "Driver payment approved", "Could not approve")}><Icon name="check" size={15} /></button>
      )}
      {p.locked ? (
        canEdit && <button type="button" className="icon-btn" title="Unapprove to edit/delete" aria-label="Unapprove" disabled={busy} onClick={() => run(() => unapproveDriverPayment(p.id), "Driver payment unapproved — back to pending", "Could not unapprove")}><Icon name="unlock" size={15} /></button>
      ) : (
        canDelete && <button type="button" className="icon-btn" title="Delete" aria-label="Delete" onClick={() => setConfirmDelete(true)}><Icon name="trash" size={15} /></button>
      )}
      {confirmDelete && (
        <ConfirmDeleteModal
          title="Delete this driver payment?"
          description="This payment is still pending, so no balance or Available Cash has moved. Deleting it can't be undone."
          onClose={() => setConfirmDelete(false)}
          onConfirm={(password) => deleteDriverPayment(p.id, password)}
          onSuccess={() => { setConfirmDelete(false); toast("Driver payment deleted", p.driverName); router.refresh(); }}
        />
      )}
    </div>
  );
}

type Entry = { kind: "dispatch"; p: SavedTransportPayment } | { kind: "other"; p: DriverOtherPaymentRow };
const entryCurrency = (e: Entry) => (e.kind === "dispatch" ? e.p.transportCurrency : e.p.currency);
const entryName = (e: Entry) => (e.kind === "dispatch" ? e.p.transporterName : e.p.driverName);

// Where the money came from (2026-12-03): a branch's own money (reduces that branch's outstanding) or company cash.
const paidFromLabel = (p: { branchName?: string | null }) => (p.branchName ? `${p.branchName} (branch money)` : "Company cash");

const PAY_FILTERS = { q: "", from: "", to: "", status: "all" };

export default function SavedTransportPaymentsPanel({ rows, drivers, otherPayments = [], canCreate, canEdit, canApprove, canDelete, canExport = false, tz }: {
  rows: TransportPayableRow[]; drivers: DriverListEntry[]; otherPayments?: DriverOtherPaymentRow[]; canCreate: boolean; canEdit: boolean; canApprove: boolean; canDelete: boolean; canExport?: boolean; tz: string;
}) {
  const { all: dispatchPayments } = useMemo(() => splitSavedTransportPayments(rows), [rows]);
  // Dispatch payments and "Other" driver payments share one table, newest first; `kind` picks the row's actions.
  const all = useMemo<Entry[]>(() => {
    const merged: Entry[] = [...dispatchPayments.map((p) => ({ kind: "dispatch" as const, p })), ...otherPayments.map((p) => ({ kind: "other" as const, p }))];
    return merged.sort((a, b) => (a.p.date < b.p.date ? 1 : a.p.date > b.p.date ? -1 : 0));
  }, [dispatchPayments, otherPayments]);

  const [detailFor, setDetailFor] = useState<string | null>(null);
  const [{ q, from, to, status }, setFilterState] = useState(PAY_FILTERS);
  const setFilter = (k: keyof typeof PAY_FILTERS, v: string) => setFilterState((f) => ({ ...f, [k]: v }));
  const filtered = useMemo(() => all.filter((e) => {
    const p = e.p;
    const hay = e.kind === "dispatch"
      ? `${e.p.transporterName} ${e.p.driverName ?? ""} ${e.p.referenceNumber} ${e.p.method} ${e.p.status} ${transportNumber(e.p.transportSeq)} ${transportPaymentNumber(e.p.seq)} ${e.p.sourceLabel} ${e.p.createdByName}`
      : `${e.p.driverName} ${e.p.driverNo} ${e.p.referenceNumber} ${e.p.method} ${e.p.status} ${driverPaymentNumber(e.p.seq)} ${e.p.notes} other ${e.p.createdByName}`;
    if (q && !hay.toLowerCase().includes(q.toLowerCase())) return false;
    if (status !== "all" && p.status !== status) return false;
    // Plain "YYYY-MM-DD" string comparison, applied to pending and approved alike.
    if (from && p.date < from) return false;
    if (to && p.date > to) return false;
    return true;
  }), [all, q, from, to, status]);
  const pendingCount = useMemo(() => all.filter((e) => e.p.status === "pending").length, [all]);
  // Per-currency totals, kept apart: approved is what has actually been paid; pending is waiting for
  // approval and has moved nothing. Never summed together, never mixed across currencies.
  const totals = useMemo(() => {
    const m = new Map<string, { approved: number; pending: number }>();
    for (const e of filtered) {
      const cur = entryCurrency(e);
      const t = m.get(cur) ?? { approved: 0, pending: 0 };
      t[e.p.status === "approved" ? "approved" : "pending"] += e.p.amount; m.set(cur, t);
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [filtered]);
  const active = !!(q || from || to || status !== "all");
  const reset = () => setFilterState(PAY_FILTERS);

  const exportColumns = ["Payment #", "Date", "Driver / Transporter", "Transport #", "Amount", "Currency", ...TRANSPORT_RATE_COLUMNS, "Method", "Reference", "Paid From", "Status", "User"];
  const exportRows = filtered.map((e) => e.kind === "dispatch"
    ? [transportPaymentNumber(e.p.seq), fmtDate(e.p.date), e.p.transporterName, transportNumber(e.p.transportSeq), e.p.amount, e.p.transportCurrency, ...transportRateCells({ amount: e.p.amount, currency: e.p.transportCurrency, exchangeRate: e.p.exchangeRate }), e.p.method, e.p.referenceNumber || "—", paidFromLabel(e.p), e.p.status === "approved" ? "Approved" : "Pending", e.p.createdByName]
    : [driverPaymentNumber(e.p.seq), fmtDate(e.p.date), e.p.driverName, "Other", e.p.amount, e.p.currency, ...transportRateCells(e.p), e.p.method, e.p.referenceNumber || "—", paidFromLabel(e.p), e.p.status === "approved" ? "Approved" : "Pending", e.p.createdByName]);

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
        {canCreate && <PayTransportButton drivers={drivers} rows={rows} otherPayments={otherPayments} tz={tz} />}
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
                <thead><tr><th>Payment #</th><th>Date</th><th>Driver / Transporter</th><th>Transport #</th><th className="num">Amount</th><th className="num">Rate (FC/$)</th><th className="num">USD Equivalent</th><th>Method</th><th>Reference</th><th>Paid From</th><th>Status</th><th>User</th><th></th></tr></thead>
                <tbody>
                  {filtered.map((e) => { const p = e.p; return (
                    <tr key={p.id}>
                      <td className="t-sub">{e.kind === "dispatch" ? transportPaymentNumber(e.p.seq) : driverPaymentNumber(e.p.seq)}</td>
                      <td className="num">{fmtDate(p.date)}</td>
                      <td className="t-name">{entryName(e)}</td>
                      <td className="t-sub" style={{ fontFamily: "var(--mono)" }}>{e.kind === "dispatch" ? transportNumber(e.p.transportSeq) : <span title={e.p.notes}>Other</span>}</td>
                      <td className="num">{money(p.amount, entryCurrency(e) as "CDF" | "USD")}{e.kind === "other" && e.p.status === "approved" && (e.p.excessOwed > 0 || e.p.appliedToOutstanding > 0) && (
                        <div className="t-sub">{e.p.appliedToOutstanding > 0 ? `reduced owed ${money(e.p.appliedToOutstanding, e.p.currency)}` : ""}{e.p.appliedToOutstanding > 0 && e.p.excessOwed > 0 ? " · " : ""}{e.p.excessOwed > 0 ? `beyond owed (driver credit) ${money(e.p.excessOwed, e.p.currency)}` : ""}</div>
                      )}</td>
                      <td className="num t-sub">{rateText(p.exchangeRate)}</td>
                      <td className="num">{usdEquivalentText({ amount: p.amount, currency: entryCurrency(e), exchangeRate: p.exchangeRate })}</td>
                      <td className="t-sub">{p.method}</td>
                      <td className="t-sub">{p.referenceNumber || "—"}</td>
                      <td className="t-sub">{paidFromLabel(p)}</td>
                      <td><StatusBadge status={p.status} tone={p.status === "approved" ? "locked" : "pending"} label={p.status === "approved" ? "Approved" : "Pending"} /></td>
                      <td className="t-sub">{p.createdByName}</td>
                      <td>{e.kind === "dispatch"
                        ? <RowActions p={e.p} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} onView={() => setDetailFor(e.p.transportId)} tz={tz} />
                        : <OtherRowActions p={e.p} canEdit={canEdit} canApprove={canApprove} canDelete={canDelete} tz={tz} />}</td>
                    </tr>
                  ); })}
                </tbody>
                <tfoot>
                  {totals.map(([cur, t]) => (
                    <tr key={cur} className="report-totals-row">
                      <td colSpan={4}>{totals.length > 1 ? `TOTAL (${cur})` : "TOTAL"} — approved{t.pending > 0 ? " · pending (not yet counted)" : ""}</td>
                      <td className="num"><div>{money(t.approved, cur as "CDF" | "USD")}</div>{t.pending > 0 && <div className="t-sub">{money(t.pending, cur as "CDF" | "USD")} pending</div>}</td>
                      <td colSpan={8}></td>
                    </tr>
                  ))}
                </tfoot>
              </table>
            </div>
          )}
        </>
      )}
      {detailFor && <TransportDetailModal transportId={detailFor} canPay={canCreate} canDelete={canDelete} canEdit={canEdit} tz={tz} onClose={() => setDetailFor(null)} />}
    </div>
  );
}
