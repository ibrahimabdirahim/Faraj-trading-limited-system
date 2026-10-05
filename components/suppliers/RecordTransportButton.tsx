"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createTransport } from "@/app/actions";
import { fmtDate, todayInZone } from "@/lib/format";
import type { TransportSourceOption } from "@/lib/transport";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import DateFieldError from "@/components/shared/DateFieldError";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// The Transport page's own "+ Record Transport" entry point (2026-09-22 redesign). A Transport
// always belongs to exactly ONE source (a Supplier Purchase or a Declarer Dispatch — see
// Transport's own schema comment), so the only thing this adds over the per-row truck icon on the
// Purchases / Declarer Dispatch tables is a source picker; it then calls the exact same
// createTransport action (same validation, same duplicate guard, same audit entry). Never a
// source-less obligation, never a second creation path.
export default function RecordTransportButton({ sources, tz }: { sources: TransportSourceOption[]; tz: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [kind, setKind] = useState<"purchase" | "dispatch">("purchase");
  const [sourceId, setSourceId] = useState("");
  const [transporterName, setTransporterName] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<"CDF" | "USD">("CDF");
  const [date, setDate] = useState(todayInZone(tz));
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");

  const options = sources.filter((s) => s.kind === kind);

  function pickSource(id: string) {
    setSourceId(id);
    const src = options.find((s) => s.id === id);
    if (src) setCurrency(src.currency);
  }

  function reset() {
    setKind("purchase"); setSourceId(""); setTransporterName(""); setAmount(""); setCurrency("CDF"); setDate(todayInZone(tz)); setReference(""); setNotes("");
  }

  async function save() {
    setError(null);
    const amountNum = parseNum(amount);
    if (!sourceId) { setError(`Choose the ${kind === "purchase" ? "purchase" : "declarer dispatch"} this transport belongs to.`); return; }
    if (amountNum <= 0) { setError("Transport amount must be greater than zero."); return; }
    setSaving(true);
    try {
      const res = await createTransport({
        purchaseId: kind === "purchase" ? sourceId : undefined, dispatchId: kind === "dispatch" ? sourceId : undefined,
        transporterName: transporterName.trim(), amount: amountNum, currency, date, reference: reference || undefined, notes: notes || undefined,
      });
      if (!res.ok) { setError(res.error ?? "Could not record transport."); return; }
      setOpen(false);
      reset();
      toast("Transport recorded", transporterName || undefined);
      router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Record Transport</button>
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="truck" size={20} stroke={2} /><h3>Record Transport</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg" style={{ maxWidth: 190 }}><label className="field-label">Source type</label>
                  <select className="field" value={kind} onChange={(e) => { setKind(e.target.value as "purchase" | "dispatch"); setSourceId(""); }}>
                    <option value="purchase">Supplier Purchase</option><option value="dispatch">Declarer Dispatch</option>
                  </select></div>
                <div className="fg"><label className="field-label">{kind === "purchase" ? "Purchase" : "Declarer Dispatch"}</label>
                  <select className="field" value={sourceId} onChange={(e) => pickSource(e.target.value)}>
                    <option value="">Select…</option>
                    {options.map((s) => <option key={s.id} value={s.id}>{fmtDate(s.date)} — {s.label}</option>)}
                  </select></div>
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Transporter</label>
                  <input className="field" value={transporterName} onChange={(e) => setTransporterName(e.target.value)} placeholder="e.g. Kambale Transport" /></div>
                <div className="fg" style={{ maxWidth: 170 }}><label className="field-label">Transport cost</label>
                  <div className="cur-input"><span className="pre">{currency === "USD" ? "$" : "FC"}</span><input className="num" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" /></div></div>
              </div>
              <div className="field-row">
                <div className="fg" style={{ maxWidth: 110 }}><label className="field-label">Currency</label>
                  <select className="field" value={currency} onChange={(e) => setCurrency(e.target.value as "CDF" | "USD")}><option>CDF</option><option>USD</option></select></div>
                <div className="fg" style={{ maxWidth: 170 }}><label className="field-label">Transport date</label>
                  <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
                <div className="fg"><label className="field-label">Reference (optional)</label><input className="field" value={reference} onChange={(e) => setReference(e.target.value)} /></div>
              </div>
              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Enter notes (optional)…" />
              <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 10 }}>
                Recording transport creates an obligation only — it never changes the source&apos;s own total and does not move cash. Pay it from this page&apos;s Pay Transport button.
              </div>
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save Transport"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
