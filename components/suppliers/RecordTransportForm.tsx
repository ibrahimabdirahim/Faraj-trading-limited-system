"use client";
import UnitValueEquivalent from "@/components/shared/UnitValueEquivalent";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createTransport } from "@/app/actions";
import { fmt, fmtDate, money, todayInZone, unitMoney } from "@/lib/format";
import { calculateLineTotal } from "@/lib/calc";
import { convertOneWay } from "@/lib/currencySettlementMath";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import DateFieldError from "@/components/shared/DateFieldError";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// A goods line READ from the linked source transaction, never re-entered here. Purchase lines
// share purchase.currency (SupplierPurchaseLine has no currency of its own); Declarer Dispatch
// lines each carry their own snapshotted currency (DeclarerDispatchLine.currency).
export type TransportSourceLine = { productName: string; quantity: number; unitCost: number; currency?: string };

// Driver details are DeclarerDispatch's own fields (driverName/driverNo/advanceAmount/
// advanceCurrency/date/arrivalDate) — shown here read-only for context only, never stored again
// on Transport. A Supplier Purchase has no driver concept, so this block is simply absent there.
export type TransportSourceDriver = {
  driverName: string; driverNo: string; advanceAmount: number; advanceCurrency: string; dispatchDate: string; arrivalDate: string | null;
};

// Transport is a SEPARATE financial obligation from its source Supplier Purchase or Declarer
// Dispatch (2026-09-20 "Correct Transport Workflow") — this trigger opens a modal that creates a
// Transport record linked to exactly ONE source (purchaseId XOR dispatchId), and never touches
// that source's own totalAmount/goods value. See createTransport (app/actions.ts) and Transport's
// own schema comment for the full rationale.
//
// 2026-09-20 "Final Transport form UI" — the goods table below is a READ-ONLY view of the linked
// source's own lines (passed in from the Purchases/Declarer Dispatch table row, never refetched
// or re-entered), so the user never types the same goods twice and no second product/stock
// transaction can be created from here. The Transport data model stores ONE amount per
// obligation — there is no per-line allocation — so the per-line "Transport" cells are
// deliberately left unallocated ("—") and the single authoritative amount appears only in the
// TOTAL row. Nothing is distributed or estimated per product: inventing a split would put
// fabricated financial figures on screen that no record actually holds.
export default function RecordTransportForm({ purchaseId, dispatchId, defaultCurrency = "CDF", tz, lines = [], sourceCurrency, sourceExchangeRate = null, driver }: {
  purchaseId?: string; dispatchId?: string; defaultCurrency?: "CDF" | "USD"; tz: string;
  lines?: TransportSourceLine[];
  // Purchase source only: the purchase's own currency and its STORED historical exchangeRate —
  // the same rate RecordPurchaseForm's own Value FC/Value $ columns use, never today's rate, so
  // these figures stay stable no matter how the current rate later moves.
  sourceCurrency?: "CDF" | "USD"; sourceExchangeRate?: number | null;
  driver?: TransportSourceDriver;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [transporterName, setTransporterName] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState<"CDF" | "USD">(defaultCurrency);
  const [date, setDate] = useState(todayInZone(tz));
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");

  const amountNum = parseNum(amount);
  // Dual FC/$ display is only possible when a historical rate exists (Purchase). A Declarer
  // Dispatch stores no exchange rate of its own, so its goods show their native value only —
  // converting through today's rate would silently change on every open, exactly the "historical
  // values must remain stable" rule this form must not break.
  const canConvert = !!sourceCurrency && !!sourceExchangeRate && sourceExchangeRate > 0;
  const lineNative = (l: TransportSourceLine) => calculateLineTotal(l.quantity, l.unitCost);
  const lineCurrency = (l: TransportSourceLine): "CDF" | "USD" => (sourceCurrency ?? (l.currency as "CDF" | "USD" | undefined) ?? "CDF");
  const lineCdf = (l: TransportSourceLine): number | null => {
    const cur = lineCurrency(l), native = lineNative(l);
    if (cur === "CDF") return native;
    return canConvert ? convertOneWay(native, cur, sourceExchangeRate!) : null;
  };
  const lineUsd = (l: TransportSourceLine): number | null => {
    const cur = lineCurrency(l), native = lineNative(l);
    if (cur === "USD") return native;
    return canConvert ? convertOneWay(native, cur, sourceExchangeRate!) : null;
  };
  const sumOrNull = (vals: (number | null)[]): number | null => vals.some((v) => v == null) ? null : vals.reduce<number>((a, v) => a + (v ?? 0), 0);
  const totalPriceByCurrency = new Map<string, number>();
  for (const l of lines) totalPriceByCurrency.set(lineCurrency(l), (totalPriceByCurrency.get(lineCurrency(l)) ?? 0) + lineNative(l));
  const totalCdf = sumOrNull(lines.map(lineCdf));
  const totalUsd = sumOrNull(lines.map(lineUsd));
  const cell = (v: number | null, digits: number) => (v == null ? "—" : fmt(v, digits));

  function reset() {
    setTransporterName(""); setAmount(""); setCurrency(defaultCurrency); setDate(todayInZone(tz)); setReference(""); setNotes("");
  }

  async function save() {
    setError(null);
    if (amountNum <= 0) { setError("Transport amount must be greater than zero."); return; }
    setSaving(true);
    try {
      const res = await createTransport({
        purchaseId, dispatchId, transporterName: transporterName.trim(), amount: amountNum, currency, date,
        reference: reference || undefined, notes: notes || undefined,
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

  const infoLabel: React.CSSProperties = { fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: ".04em", textTransform: "uppercase" };
  const infoValue: React.CSSProperties = { fontSize: 13.5, fontWeight: 600 };

  return (
    <>
      <button type="button" className="icon-btn" title="Record transport" aria-label="Record transport" onClick={() => setOpen(true)}><Icon name="truck" size={15} /></button>
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="truck" size={20} stroke={2} /><h3>Record Transport</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              {driver && (
                <div className="card" style={{ padding: "12px 14px", marginBottom: 14, background: "var(--surface-2)" }}>
                  <div style={{ ...infoLabel, marginBottom: 8 }}>Driver details <span style={{ fontWeight: 500, textTransform: "none", letterSpacing: 0 }}>— from the linked dispatch</span></div>
                  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: "8px 18px" }}>
                    <div><div style={infoLabel}>Driver name</div><div style={infoValue}>{driver.driverName || "Not specified"}</div></div>
                    <div><div style={infoLabel}>Driver no.</div><div style={infoValue}>{driver.driverNo || "—"}</div></div>
                    <div><div style={infoLabel}>Advance taken</div><div style={infoValue} className="num">{driver.advanceAmount > 0 ? money(driver.advanceAmount, driver.advanceCurrency as "CDF" | "USD") : "—"}</div></div>
                    <div><div style={infoLabel}>Dispatched date</div><div style={infoValue} className="num">{fmtDate(driver.dispatchDate)}</div></div>
                    <div><div style={infoLabel}>Arrival date</div><div style={infoValue} className="num">{driver.arrivalDate ? fmtDate(driver.arrivalDate) : "—"}</div></div>
                  </div>
                </div>
              )}

              <div className="field-row">
                <div className="fg"><label className="field-label">Transporter</label>
                  <input className="field" value={transporterName} onChange={(e) => setTransporterName(e.target.value)} placeholder="e.g. Kambale Transport" /></div>
                <div className="fg" style={{ maxWidth: 170 }}><label className="field-label">Transport cost</label>
                  <div className="cur-input"><span className="pre">{currency === "USD" ? "$" : "FC"}</span><input className="num" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0" /></div></div>
                <div className="fg" style={{ maxWidth: 110 }}><label className="field-label">Currency</label>
                  <select className="field" value={currency} onChange={(e) => setCurrency(e.target.value as "CDF" | "USD")}><option>CDF</option><option>USD</option></select></div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Transport date</label>
                  <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
              </div>

              <div style={{ ...infoLabel, margin: "4px 0 6px" }}>Goods <span style={{ fontWeight: 500, textTransform: "none", letterSpacing: 0 }}>— from the linked {purchaseId ? "purchase" : "dispatch"}, read-only</span></div>
              <div className="card table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Goods</th>
                      <th className="num" style={{ width: 80 }}>Qty</th>
                      <th className="num" style={{ width: 110 }}>Price</th>
                      <th className="num" style={{ width: 110 }}>Transport</th>
                      <th className="num" style={{ width: 120 }}>Value FC</th>
                      <th className="num" style={{ width: 110 }}>Value $</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.length === 0 ? (
                      <tr><td colSpan={6} className="t-sub" style={{ textAlign: "center", padding: "14px 8px" }}>This {purchaseId ? "purchase" : "dispatch"} has no product lines — the transport amount above still records against it.</td></tr>
                    ) : lines.map((l, i) => (
                      <tr key={i}>
                        <td className="t-name">{l.productName}</td>
                        <td className="num">{fmt(l.quantity)}</td>
                        {/* Source currency labelled; the equivalent only for a purchase source, at that purchase's
                            own STORED rate (a dispatch line has no rate of its own — none is guessed). */}
                        <td className="num">{unitMoney(l.unitCost, lineCurrency(l))}<UnitValueEquivalent amount={l.unitCost} currency={lineCurrency(l)} rate={sourceCurrency ? sourceExchangeRate : null} /></td>
                        <td className="num t-sub" title="Transport is recorded as one amount for the whole shipment — it is not split per product.">—</td>
                        <td className="num">{cell(lineCdf(l), 0)}</td>
                        <td className="num">{cell(lineUsd(l), 2)}</td>
                      </tr>
                    ))}
                  </tbody>
                  {lines.length > 0 && (
                    <tfoot>
                      <tr className="report-totals-row">
                        <td>TOTAL</td>
                        <td className="num">{fmt(lines.reduce((a, l) => a + l.quantity, 0))}</td>
                        <td className="num">{[...totalPriceByCurrency.entries()].map(([cur, v]) => money(v, cur as "CDF" | "USD")).join(" · ")}</td>
                        <td className="num">{amountNum > 0 ? money(amountNum, currency) : "—"}</td>
                        <td className="num">{cell(totalCdf, 0)}</td>
                        <td className="num">{cell(totalUsd, 2)}</td>
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
              {lines.length > 0 && !canConvert && (
                <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 6 }}>
                  {purchaseId
                    ? "This purchase has no exchange rate recorded, so only its native-currency value is shown — no rate is assumed."
                    : "A dispatch stores no exchange rate of its own, so each line shows its native-currency value only — no rate is assumed."}
                </div>
              )}

              <div className="field-row" style={{ marginTop: 14 }}>
                <div className="fg"><label className="field-label">Reference (optional)</label><input className="field" value={reference} onChange={(e) => setReference(e.target.value)} /></div>
              </div>
              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Enter notes (optional)…" />
              <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 10 }}>
                Recording transport creates an obligation only — it never changes this {purchaseId ? "purchase" : "dispatch"}&apos;s own total and does not move cash. Pay it from the Transport tab.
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
