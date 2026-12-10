"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import StatusBadge from "@/components/shared/StatusBadge";
import ConfirmDeleteModal from "@/components/shared/ConfirmDeleteModal";
import { toast } from "@/lib/toast";
import { fmt, fmtDate, money, unitMoney } from "@/lib/format";
import { transportNumber, transportRoom, TRANSPORT_SOURCE_LABEL, type TransportDetail, type TransportPaymentStatus } from "@/lib/transport";
import { getTransportDetailAction, deleteTransportPayment, updateTransportDetails, getTransportDriverOptionsAction } from "@/app/actions";
import { TRANSPORT_TEXT_MAX } from "@/lib/transportEdit";
import { isNextRedirectError } from "@/lib/nextRedirect";
import RecordTransportPaymentForm from "./RecordTransportPaymentForm";
import { rateText, usdEquivalentText } from "@/lib/transportRate";

const STATUS_TONE: Record<TransportPaymentStatus, "approved" | "pending" | "blocked"> = { paid: "approved", partial: "pending", unpaid: "blocked" };
const STATUS_LABEL: Record<TransportPaymentStatus, string> = { paid: "Paid", partial: "Partially Paid", unpaid: "Unpaid" };
const SOURCE_LABEL = TRANSPORT_SOURCE_LABEL;

// Transport Details (2026-09-25) — one obligation in full, fetched through getTransportDetailAction
// (server-gated on suppliers:view) so a client can never read an obligation it isn't allowed to.
// Driver resolves through the source dispatch (never typed here); the calculation block shows the
// stored amount and, for a per-line-allocated dispatch Transport, the quantity and per-unit figure
// it was derived from — display only, nothing is recomputed. Paying uses the SAME
// RecordTransportPaymentForm as the Transport page.
// canDelete (2026-09-25 redesign): the Payments list here is where a transport payment is deleted
// — the SAME password-gated deleteTransportPayment action (suppliers:delete) the former Payments
// tab used; the modal then re-reads the detail so Paid/Outstanding/Status reflect the reversal.
export default function TransportDetailModal({ transportId, canPay, canDelete = false, canEdit = false, tz, onClose }: { transportId: string; canPay: boolean; canDelete?: boolean; canEdit?: boolean; tz: string; onClose: () => void }) {
  const router = useRouter();
  const [detail, setDetail] = useState<TransportDetail | null | undefined>(undefined);
  const [reload, setReload] = useState(0);
  const [deleting, setDeleting] = useState<TransportDetail["payments"][number] | null>(null);
  useEffect(() => {
    let cancelled = false;
    getTransportDetailAction(transportId).then((d) => { if (!cancelled) setDetail(d); }).catch((err) => { if (isNextRedirectError(err)) throw err; if (!cancelled) setDetail(null); });
    return () => { cancelled = true; };
  }, [transportId, reload]);
  const cur = detail?.currency ?? "CDF";
  // Name / reference editing (2026-11-23): ONLY these two text fields are sent; the server re-checks permission, validation and which fields may change.
  const [editing, setEditing] = useState(false); const [nameDraft, setNameDraft] = useState(""); const [refDraft, setRefDraft] = useState(""); const [saving, setSaving] = useState(false); const [editError, setEditError] = useState("");
  const [driverDraft, setDriverDraft] = useState(""); const [driverOptions, setDriverOptions] = useState<Awaited<ReturnType<typeof getTransportDriverOptionsAction>> | null>(null);
  function startEdit() {
    if (!detail) return; setNameDraft(detail.recordedTransporterName); setRefDraft(detail.reference); setDriverDraft(detail.driverId ?? ""); setDriverOptions(null); setEditError(""); setEditing(true);
    getTransportDriverOptionsAction(detail.id).then(setDriverOptions).catch(() => setDriverOptions({ blocked: "Could not load drivers.", drivers: [], currentDriverId: null, dispatchNumber: null, transportNumbers: [] }));
  }
  async function saveEdit() {
    if (!detail) return; setSaving(true); setEditError("");
    try {
      const res = await updateTransportDetails({ id: detail.id, ...(detail.nameEditable ? { transporterName: nameDraft } : {}), reference: refDraft, ...(driverOptions && !driverOptions.blocked && driverDraft && driverDraft !== (detail.driverId ?? "") ? { driverId: driverDraft } : {}) });
      if (!res.ok) { setEditError(res.error ?? "Could not save."); return; }
      toast(res.changed ? "Transport updated" : "No changes", transportNumber(detail.seq)); setEditing(false); setReload((n) => n + 1); router.refresh();
    } catch (err) { if (isNextRedirectError(err)) throw err; setEditError("Could not save. Please try again."); } finally { setSaving(false); }
  }

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 760 }}>
        <div className="modal-head"><Icon name="truck" size={20} stroke={2} /><h3>Transport {detail ? transportNumber(detail.seq) : ""}</h3>
          {detail && <span style={{ marginLeft: 10 }}><StatusBadge status={detail.status} tone={STATUS_TONE[detail.status]} label={STATUS_LABEL[detail.status]} /></span>}
          <button type="button" className="close" onClick={onClose}><Icon name="x" size={18} /></button></div>
        <div className="modal-body" style={{ maxHeight: "72vh", overflowY: "auto" }}>
          {detail === undefined ? (
            <div style={{ color: "var(--muted)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>Loading…</div>
          ) : detail === null ? (
            <div style={{ color: "var(--muted)", fontSize: 13, padding: "30px 0", textAlign: "center" }}>This transport record could not be loaded.</div>
          ) : (
            <>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 12 }}>
                <div className="review-block" style={{ marginBottom: 0 }}>
                  <div className="review-line"><span className="rl">Driver</span><span className="rv">{editing && driverOptions && !driverOptions.blocked
                    ? <select className="field" value={driverDraft} onChange={(e) => setDriverDraft(e.target.value)} aria-label="Driver" data-testid="edit-driver">
                        {!detail.driverId && <option value="">Select driver…</option>}
                        {driverOptions.drivers.map((d) => <option key={d.id} value={d.id}>{d.name}{d.driverNo ? ` (${d.driverNo})` : ""}</option>)}
                      </select>
                    : detail.driverId ? <Link href={`/inventory/drivers/${detail.driverId}`}>{detail.driverName}</Link> : detail.transporterName}</span></div>
                  {editing && driverOptions && !driverOptions.blocked && <div className="t-sub" style={{ fontSize: 12, padding: "4px 0" }} data-testid="driver-edit-note">This changes the driver on dispatch {driverOptions.dispatchNumber}, so it applies to all of its transport ({driverOptions.transportNumbers.join(", ")}) and their payments, including approved ones. Amounts and company totals do not change. “Other” driver payments and driver opening balances stay where they are.</div>}
                  {editing && driverOptions?.blocked && <div className="t-sub" style={{ fontSize: 12, padding: "4px 0" }} data-testid="driver-locked-note">{driverOptions.blocked}</div>}
                  {editing && detail.nameEditable && <div className="review-line"><span className="rl">Transporter name</span><span className="rv"><input className="field" value={nameDraft} maxLength={TRANSPORT_TEXT_MAX} onChange={(e) => setNameDraft(e.target.value)} aria-label="Transporter name" data-testid="edit-transporter-name" /></span></div>}
                  {editing && !detail.nameEditable && <div className="review-line"><span className="rl">Transporter name</span><span className="rv t-sub" data-testid="name-locked-note">{detail.lineAllocated ? "Set on its purchase / dispatch form" : "Follows the dispatch's driver"}</span></div>}
                  <div className="review-line"><span className="rl">Reference</span><span className="rv" data-testid="transport-reference">{editing ? <input className="field" value={refDraft} maxLength={TRANSPORT_TEXT_MAX} onChange={(e) => setRefDraft(e.target.value)} aria-label="Reference" data-testid="edit-reference" /> : (detail.reference || "—")}</span></div>
                  {editError && <div className="review-line" role="alert" style={{ color: "var(--crit)", fontSize: 12.5 }}>{editError}</div>}
                  <div className="review-line"><span className="rl">Driver No</span><span className="rv" style={{ fontFamily: "var(--mono)" }}>{detail.driverNo || "—"}</span></div>
                  <div className="review-line"><span className="rl">{detail.sourceType === "unlinked" ? "Source" : SOURCE_LABEL[detail.sourceType]}</span><span className="rv" style={{ fontFamily: "var(--mono)" }}>{detail.sourceType === "unlinked" ? SOURCE_LABEL.unlinked : (detail.sourceNumber || "—")}</span></div>
                  {detail.sourceType !== "unlinked" && <div className="review-line"><span className="rl">{detail.sourceType === "dispatch" ? "Declarer" : "Supplier"}</span><span className="rv">{detail.declarerName ?? detail.supplierName ?? "—"}</span></div>}
                  {detail.sourceType !== "unlinked" && <div className="review-line"><span className="rl">{detail.sourceType === "dispatch" ? "Dispatch Date" : "Purchase Date"}</span><span className="rv num">{detail.sourceDate ? fmtDate(detail.sourceDate) : "—"}</span></div>}
                  <div className="review-line"><span className="rl">Transport Date</span><span className="rv num">{fmtDate(detail.date)}</span></div>
                  <div className="review-line"><span className="rl">Currency</span><span className="rv">{detail.currency}</span></div>
                  {/* Renamed from "Approval" (2026-09-26): the SOURCE dispatch's real status, never a
                      fabricated Transport-level approval — Transport itself has no approval lifecycle. */}
                  <div className="review-line"><span className="rl">Source Status</span><span className="rv">{detail.sourceApproval ? <StatusBadge status={detail.sourceApproval} tone={detail.sourceApproval === "approved" ? "approved" : "pending"} label={detail.sourceApproval === "approved" ? "Approved" : "Pending"} /> : <span className="t-sub">— (no approval step for this source)</span>}</span></div>
                </div>
                <div className="review-block" style={{ marginBottom: 0 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: ".04em", padding: "10px 0 2px" }}>TRANSPORT CALCULATION</div>
                  <div className="review-line"><span className="rl">Quantity</span><span className="rv num">{detail.totalQuantity > 0 ? fmt(detail.totalQuantity) : "—"}</span></div>
                  <div className="review-line"><span className="rl">Transport / Unit</span><span className="rv num">{detail.transportPerUnit != null ? unitMoney(detail.transportPerUnit, cur) : (detail.lineAllocated ? "varies by line" : "—")}</span></div>
                  <div className="review-line"><span className="rl">Total Transport</span><span className="rv num" style={{ fontWeight: 700 }}>{money(detail.amount, cur)}</span></div>
                  <div className="review-line"><span className="rl">Paid</span><span className="rv num">{money(detail.paid, cur)}</span></div>
                  <div className="review-line"><span className="rl">Outstanding</span><span className="rv num" style={{ color: detail.outstanding > 0 ? "var(--crit)" : undefined, fontWeight: 700 }}>{money(detail.outstanding, cur)}</span></div>
                  <div className="review-line"><span className="rl">Status</span><span className="rv"><StatusBadge status={detail.status} tone={STATUS_TONE[detail.status]} label={STATUS_LABEL[detail.status]} /></span></div>
                </div>
              </div>

              {detail.lines.length > 0 && (
                <>
                  <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", margin: "14px 0 6px", letterSpacing: ".04em" }}>GOODS</div>
                  <div className="card table-wrap">
                    <table>
                      <thead><tr><th>Product</th><th className="num">Quantity</th><th className="num">Unit Price</th><th className="num">Amount</th>{detail.lineAllocated && <th className="num">Transport / Unit</th>}{detail.lineAllocated && <th className="num">Transport</th>}</tr></thead>
                      <tbody>
                        {detail.lines.map((l, i) => (
                          <tr key={i}>
                            <td>{l.productName}</td>
                            <td className="num">{fmt(l.quantity)}</td>
                            <td className="num">{unitMoney(l.unitCost, l.currency as "CDF" | "USD")}</td>
                            <td className="num">{money(l.value, l.currency as "CDF" | "USD")}</td>
                            {detail.lineAllocated && <td className="num">{l.transportCost > 0 ? unitMoney(l.transportPerUnit, cur) : "—"}</td>}
                            {detail.lineAllocated && <td className="num">{l.transportCost > 0 ? money(l.transportCost, cur) : "—"}</td>}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", margin: "14px 0 6px", letterSpacing: ".04em" }}>PAYMENTS ({detail.payments.length})</div>
              {detail.payments.length === 0 ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)" }}>No payments yet.</div>
              ) : (
                <div className="card table-wrap">
                  <table>
                    <thead><tr><th>Date</th><th className="num">Amount</th><th className="num">Rate (FC/$)</th><th className="num">USD Equivalent</th><th>Method</th><th>Reference</th><th>Recorded By</th><th>Status</th>{canDelete && <th></th>}</tr></thead>
                    <tbody>
                      {detail.payments.map((p) => (
                        <tr key={p.id}><td className="num">{fmtDate(p.date)}</td><td className="num">{money(p.amount, cur)}{p.payeeDriverName && <div className="t-sub" style={{ fontSize: 11 }}>Paid to {p.payeeDriverName}</div>}</td><td className="num t-sub">{rateText(p.exchangeRate)}</td><td className="num">{usdEquivalentText({ amount: p.amount, currency: cur, exchangeRate: p.exchangeRate })}</td><td className="t-sub">{p.method}</td><td className="t-sub">{p.referenceNumber || "—"}</td><td className="t-sub">{p.createdByName}</td>
                          <td><StatusBadge status={p.status ?? "approved"} tone={(p.status ?? "approved") === "approved" ? "locked" : "pending"} label={(p.status ?? "approved") === "approved" ? "Approved" : "Pending"} /></td>
                          {canDelete && <td>{p.locked === false && <div style={{ display: "flex", justifyContent: "flex-end" }}><button type="button" className="icon-btn" title="Delete payment" aria-label="Delete payment" onClick={() => setDeleting(p)}><Icon name="trash" size={15} /></button></div>}</td>}</tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {detail.notes && <div style={{ marginTop: 12, fontSize: 13 }}><b>Notes: </b>{detail.notes}</div>}
            </>
          )}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose}>Close</button>
          {detail && canEdit && !editing && <button type="button" className="btn" onClick={startEdit} data-testid="edit-transport">Edit transport</button>}
          {detail && editing && <><button type="button" className="btn" disabled={saving} onClick={() => setEditing(false)}>Cancel</button><button type="button" className="btn btn-primary" disabled={saving} onClick={saveEdit} data-testid="save-transport-edit">{saving ? "Saving…" : "Save"}</button></>}
          <div className="spacer" />
          {detail && !editing && canPay && transportRoom(detail) > 0 && (
            <RecordTransportPaymentForm transportId={detail.id} transportSeq={detail.seq} transporterName={detail.transporterName} driverName={detail.driverName} driverNo={detail.driverNo} transportCost={detail.amount} paidSoFar={detail.paid} currency={cur} outstanding={transportRoom(detail)} tz={tz} />
          )}
        </div>
      </div>
      {deleting && detail && (
        <ConfirmDeleteModal
          title="Delete this transport payment?"
          description={`This payment (${money(deleting.amount, cur)}) is still pending, so no balance or Available Cash has moved. Deleting it can't be undone.`}
          onClose={() => setDeleting(null)}
          onConfirm={(password) => deleteTransportPayment(deleting.id, password)}
          onSuccess={() => { setDeleting(null); toast("Transport payment deleted", detail.transporterName); setReload((n) => n + 1); router.refresh(); }}
        />
      )}
    </div>
  );
}
