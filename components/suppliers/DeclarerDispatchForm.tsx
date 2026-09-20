"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createDeclarerDispatch, updateDeclarerDispatch, getDeclarerStockOptionsAction } from "@/app/actions";
import { fmt, todayInZone, unitMoney, money } from "@/lib/format";
import { isNextRedirectError } from "@/lib/nextRedirect";
import DriverForm from "@/components/inventory/DriverForm";
import DriverDetailModal from "@/components/inventory/DriverDetailModal";
import TransportSection, { EMPTY_TRANSPORT_DRAFT, type ExistingTransport, type TransportDraft } from "./TransportSection";

type Declarer = { id: string; name: string };
type Driver = { id: string; name: string; driverNo: string; status: string; notes: string };
type StockOption = { productId: string; productName: string; unit: string; available: number; landedCost: number; currency: string };
type Line = { productId: string; quantity: string };
type EditingDispatch = {
  id: string; declarerId: string; driverId: string | null; date: string; arrivalDate: string | null;
  advanceAmount: number; advanceCurrency: string; reference: string; notes: string;
  lines: { productId: string; productName: string; quantity: number; unitCost: number; currency: string }[];
  transports?: ExistingTransport[];
};

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const EMPTY_LINE: Line = { productId: "", quantity: "" };

// Declarer Stock -> Central Stock, the ONE path that moves physical goods out of Declarer Stock
// (§6-7 of the 2026-09-11 spec) — deliberately no destination picker at all (always THE canonical
// Central Branch, resolved server-side). Every line's product comes from THIS declarer's own
// current Declarer Stock (see getDeclarerStockOptionsAction) — never a free product search, since
// a declarer can only ever dispatch what it's actually holding.
//
// Driver (2026-09-14 "add driver to declarer dispatch") is REQUIRED — pure shipment metadata, no
// accounting/inventory effect of its own (see resolveDeclarerDispatchDriver/
// resolveDeclarerDispatchLineCosts in app/actions.ts, both server-derived and independent of each
// other). Arrival Date is optional — no workflow gates on it, matching §7 of that spec.
export default function DeclarerDispatchForm({ declarers, drivers, dispatch, trigger, canRecordTransport = false, tz }: {
  declarers: Declarer[]; drivers: Driver[]; dispatch?: EditingDispatch; trigger?: React.ReactNode; canRecordTransport?: boolean; tz: string;
}) {
  const router = useRouter();
  const editing = !!dispatch;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [declarerId, setDeclarerId] = useState(dispatch?.declarerId ?? declarers[0]?.id ?? "");
  const [driverId, setDriverId] = useState(dispatch?.driverId ?? "");
  const [viewingDriver, setViewingDriver] = useState(false);
  const [date, setDate] = useState(dispatch?.date ?? todayInZone(tz));
  const [arrivalDate, setArrivalDate] = useState(dispatch?.arrivalDate ?? "");
  const [advanceAmount, setAdvanceAmount] = useState(dispatch?.advanceAmount ? String(dispatch.advanceAmount) : "");
  const [advanceCurrency, setAdvanceCurrency] = useState(dispatch?.advanceCurrency ?? "CDF");
  // Saved as its own separate Transport obligation — never part of the goods value (see TransportSection).
  const [transportDraft, setTransportDraft] = useState<TransportDraft>(EMPTY_TRANSPORT_DRAFT);
  const [reference, setReference] = useState(dispatch?.reference ?? "");
  const [notes, setNotes] = useState(dispatch?.notes ?? "");
  const [lines, setLines] = useState<Line[]>(
    dispatch?.lines.length ? dispatch.lines.map((l) => ({ productId: l.productId, quantity: String(l.quantity) })) : [{ ...EMPTY_LINE }]
  );
  const [options, setOptions] = useState<{ declarerId: string; rows: StockOption[] } | null>(null);

  useEffect(() => {
    if (!open || !declarerId) return;
    let cancelled = false;
    // Editing (2026-09-13 over-dispatch fix): a dispatch reachable in this form is always still
    // pending (see DeclarerDispatchTable's own `!row.locked` gate on rendering this form at all),
    // so its own lines were never subtracted from Declarer Stock in the first place — passing its
    // product ids just guarantees each one still appears (with its TRUE current figure) even if
    // this declarer's stock of it is otherwise exhausted elsewhere, never a fabricated "add back".
    getDeclarerStockOptionsAction(declarerId, dispatch?.lines.map((l) => l.productId) ?? [])
      .then((rows) => {
        if (cancelled) return;
        setOptions({ declarerId, rows });
      })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, declarerId]);

  const rows = options?.declarerId === declarerId ? options.rows : null;

  function updateLine(i: number, patch: Partial<Line>) {
    setLines((p) => p.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  }

  // Client-side stock check (2026-09-13 over-dispatch fix, §2/§3) — purely a fast, immediate-
  // feedback mirror of the SAME rule the server enforces authoritatively (checkDeclarerDispatchStock
  // in lib/declarers.ts); `rows`/`opt.available` here is the identical figure that function reads,
  // just possibly a few seconds stale by the time Submit is actually clicked. This can never be the
  // real gate — see createDeclarerDispatch/updateDeclarerDispatch's own server-side re-check for
  // why a stale browser snapshot must never be trusted alone.
  const exceedingLine = (l: Line): StockOption | null => {
    if (!l.productId || !rows) return null;
    const qty = parseNum(l.quantity);
    if (qty <= 0) return null;
    const opt = rows.find((r) => r.productId === l.productId);
    return opt && qty > opt.available ? opt : null;
  };
  const hasExceedingLine = lines.some((l) => exceedingLine(l) !== null);

  function reset() {
    setDeclarerId(declarers[0]?.id ?? ""); setDriverId(""); setDate(todayInZone(tz)); setArrivalDate("");
    setAdvanceAmount(""); setAdvanceCurrency("CDF"); setReference(""); setNotes(""); setLines([{ ...EMPTY_LINE }]); setTransportDraft(EMPTY_TRANSPORT_DRAFT);
  }

  async function save() {
    setError(null);
    const validLines = lines.filter((l) => l.productId && parseNum(l.quantity) > 0);
    if (!declarerId || validLines.length === 0) { setError("Declarer and at least one product/quantity are required."); return; }
    if (!driverId) { setError(drivers.length === 0 ? "No drivers available. Add a driver first." : "Please select a driver."); return; }
    for (const l of validLines) {
      const over = exceedingLine(l);
      if (over) { setError(`Insufficient Declarer Stock for ${over.productName}. Available: ${fmt(over.available)} ${over.unit}.`); return; }
    }
    setSaving(true);
    try {
      const input = {
        declarerId, driverId, date, arrivalDate: arrivalDate || undefined,
        advanceAmount: parseNum(advanceAmount), advanceCurrency,
        transport: canRecordTransport && !(dispatch?.transports?.length) && parseNum(transportDraft.amount) > 0
          ? { transporterName: transportDraft.transporterName.trim(), amount: parseNum(transportDraft.amount), currency: transportDraft.currency } : undefined,
        reference, notes,
        lines: validLines.map((l) => {
          const opt = rows?.find((r) => r.productId === l.productId);
          return { productId: l.productId, quantity: parseNum(l.quantity), unitCost: opt?.landedCost ?? 0, currency: opt?.currency ?? "USD" };
        }),
      };
      const res = editing ? await updateDeclarerDispatch({ ...input, id: dispatch.id }) : await createDeclarerDispatch(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Declarer dispatch updated" : "Declarer dispatch recorded", "Central Stock will update once approved");
        router.refresh();
      } else setError(res.error ?? "Could not record dispatch.");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      setError("Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {trigger ? (
        <span onClick={() => setOpen(true)}>{trigger}</span>
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="transfer" className="ico" size={16} />Declarer Dispatch</button>
      )}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 620 }}>
            <div className="modal-head"><Icon name="transfer" size={20} stroke={2} /><h3>{editing ? "Edit Declarer Dispatch" : "Declarer Dispatch"}</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              {/* DRIVER DETAILS (2026-09-14 "declarer dispatch: add driver details only") — pure
                  shipment metadata attached to this dispatch, never read by any accounting/
                  inventory calculation (see resolveDeclarerDispatchDriver in app/actions.ts and
                  DeclarerDispatch.advanceAmount's own schema comment). Driver Name/Phone No. are
                  read-only, derived from the selected Driver record — never editable here;
                  changing a driver's own master data happens only on the Drivers management page
                  (DriverForm). Advance/Dispatch Date/Arrival Date are real inputs that belong to
                  THIS dispatch specifically (a driver can get a different advance every trip),
                  saved directly on the DeclarerDispatch row. */}
              <div className="card" style={{ padding: 12, marginBottom: 14, background: "var(--surface-2)" }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: ".04em", marginBottom: 8 }}>DRIVER DETAILS</div>
                <div className="fg">
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <label className="field-label" style={{ marginBottom: 0 }}>Driver</label>
                    {/* Always available (2026-09-14 follow-up) — not just when the list is empty,
                        so a new driver can be added on the fly without leaving this form. Newly
                        created driver is auto-selected (see onCreated below) rather than leaving
                        the field on "Select driver…" for the user to find it themselves once the
                        list refreshes. */}
                    <DriverForm onCreated={setDriverId} trigger={<button type="button" style={{ fontSize: 11.5, color: "var(--brand)", background: "none", border: "none", padding: 0, cursor: "pointer", textDecoration: "underline", display: "flex", alignItems: "center", gap: 3 }}><Icon name="plus" size={12} stroke={2.4} />Add driver</button>} />
                  </div>
                  {/* Deliberately larger/more open than a standard .field select (2026-09-14
                      follow-up) — this is the first, most prominent choice in the Driver Details
                      section, not a compact inline dropdown, so it reads with the same visual
                      weight as the open Driver Name/Phone No. rows below it. Still a real native
                      <select> — same click-to-choose-one-option behavior as every other dropdown
                      in this app, just sized to feel open rather than cramped. */}
                  <select
                    className="field" value={driverId} onChange={(e) => setDriverId(e.target.value)} disabled={drivers.length === 0}
                    style={{ padding: "12px 14px", fontSize: 15, minHeight: 46 }}
                  >
                    <option value="">{drivers.length === 0 ? "No drivers yet — add one first" : "Select driver…"}</option>
                    {drivers.map((d) => <option key={d.id} value={d.id}>{d.name}{d.driverNo ? ` — ${d.driverNo}` : ""}</option>)}
                  </select>
                </div>

                {(() => {
                  const selectedDriver = drivers.find((d) => d.id === driverId);
                  if (!selectedDriver) return null;
                  return (
                    <div style={{ marginTop: 10 }}>
                      <div className="review-line" style={{ padding: "3px 0", border: "none" }}><span className="rl">Driver Name</span><span className="rv">{selectedDriver.name}</span></div>
                      <div className="review-line" style={{ padding: "3px 0", border: "none" }}><span className="rl">Phone No.</span><span className="rv">{selectedDriver.driverNo || "—"}</span></div>
                      <div className="field-row" style={{ marginTop: 8 }}>
                        <div className="fg"><label className="field-label">Advance (optional)</label>
                          <input className="field num" inputMode="numeric" placeholder="0" value={advanceAmount} onChange={(e) => setAdvanceAmount(e.target.value)} /></div>
                        <div className="fg" style={{ maxWidth: 110 }}><label className="field-label">Currency</label>
                          <select className="field" value={advanceCurrency} onChange={(e) => setAdvanceCurrency(e.target.value)}><option value="CDF">CDF</option><option value="USD">USD</option></select></div>
                      </div>
                      <div className="field-row" style={{ marginTop: 8 }}>
                        <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Dispatch Date</label>
                          <input type="date" className="field num" value={date} onChange={(e) => setDate(e.target.value)} /></div>
                        <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Arrival Date (optional)</label>
                          <input type="date" className="field num" value={arrivalDate} onChange={(e) => setArrivalDate(e.target.value)} /></div>
                      </div>
                      <button type="button" onClick={() => setViewingDriver(true)} style={{ marginTop: 8, fontSize: 11.5, color: "var(--brand)", background: "none", border: "none", padding: 0, cursor: "pointer", textDecoration: "underline" }}>View full driver details</button>
                    </div>
                  );
                })()}
                {viewingDriver && (() => {
                  const selectedDriver = drivers.find((d) => d.id === driverId);
                  return selectedDriver ? <DriverDetailModal driver={selectedDriver} onClose={() => setViewingDriver(false)} /> : null;
                })()}
              </div>

              {/* Existing Declarer Dispatch form — unchanged from before Driver Details was added. */}
              <div className="field-row">
                <div className="fg"><label className="field-label">Declarer</label>
                  <select className="field" value={declarerId} onChange={(e) => { setDeclarerId(e.target.value); setLines([{ ...EMPTY_LINE }]); }}>
                    {declarers.length === 0 && <option value="">No declarers yet</option>}
                    {declarers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </div>
              </div>

              <div className="notice" style={{ background: "var(--surface-2)", borderColor: "var(--border)" }}>
                <Icon name="info" className="ico" size={16} />
                <div>Destination is always Central Stock — pure inventory movement, no supplier/declarer debt or payment is created here.</div>
              </div>

              <label className="field-label" style={{ marginTop: 10 }}>Products &amp; quantity</label>
              <div style={{ marginTop: 4 }}>
                {lines.map((l, i) => {
                  const opt = rows?.find((r) => r.productId === l.productId);
                  const over = exceedingLine(l);
                  const qty = parseNum(l.quantity);
                  const goodsValue = opt && qty > 0 ? qty * opt.landedCost : 0;
                  return (
                    <div key={i} className="card" style={{ padding: 10, marginBottom: 8, background: "var(--surface-2)", ...(over ? { borderColor: "var(--crit)" } : {}) }}>
                      <div style={{ display: "grid", gridTemplateColumns: "1fr 110px 30px", gap: 8, alignItems: "center" }}>
                        <select className="field" value={l.productId} onChange={(e) => updateLine(i, { productId: e.target.value })} disabled={!rows}>
                          <option value="">{rows ? "Select product…" : "Loading declarer stock…"}</option>
                          {(rows ?? []).filter((r) => r.available > 0 || r.productId === l.productId).map((r) => (
                            <option key={r.productId} value={r.productId}>{r.productName} — {fmt(r.available)} {r.unit} available</option>
                          ))}
                        </select>
                        <input className="field num" placeholder="Qty" value={l.quantity} onChange={(e) => updateLine(i, { quantity: e.target.value })} style={over ? { borderColor: "var(--crit)", color: "var(--crit)" } : undefined} />
                        <button type="button" className="rm-line" onClick={() => setLines((p) => p.filter((_, j) => j !== i))}><Icon name="x" size={15} /></button>
                      </div>
                      {over ? (
                        <div style={{ fontSize: 11.5, color: "var(--crit)", marginTop: 6, fontWeight: 600 }}>
                          Insufficient Declarer Stock. Available: {fmt(over.available)} {over.unit} — requested {fmt(parseNum(l.quantity))} {over.unit}.
                        </div>
                      ) : opt && (
                        <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6 }}>
                          Available Declarer Stock: {fmt(opt.available)} {opt.unit} · Unit Cost: {unitMoney(opt.landedCost, opt.currency as "CDF" | "USD")}
                          {qty > 0 && <> · Goods Value: <b style={{ color: "var(--text)" }}>{money(goodsValue, opt.currency as "CDF" | "USD")}</b></>}
                        </div>
                      )}
                    </div>
                  );
                })}
                <button type="button" className="add-line" onClick={() => setLines((p) => [...p, { ...EMPTY_LINE }])}><Icon name="plus" size={15} stroke={2.2} />Add another product</button>
                {(() => {
                  const totalsByCurrency = new Map<string, number>();
                  for (const l of lines) {
                    const opt = rows?.find((r) => r.productId === l.productId);
                    const qty = parseNum(l.quantity);
                    if (!opt || qty <= 0) continue;
                    totalsByCurrency.set(opt.currency, (totalsByCurrency.get(opt.currency) ?? 0) + qty * opt.landedCost);
                  }
                  if (totalsByCurrency.size === 0) return null;
                  return (
                    <div className="review-line" style={{ marginTop: 8, fontWeight: 700 }}>
                      <span className="rl">TOTAL GOODS VALUE</span>
                      <span className="rv num">{[...totalsByCurrency.entries()].map(([cur, v]) => money(v, cur as "CDF" | "USD")).join(" · ")}</span>
                    </div>
                  );
                })()}
              </div>

              {canRecordTransport && <TransportSection existing={dispatch?.transports} draft={transportDraft} onChange={setTransportDraft} sourceLabel="dispatch" />}

              <div className="field-row" style={{ marginTop: 14 }}>
                <div className="fg"><label className="field-label">Reference (optional)</label><input className="field" value={reference} onChange={(e) => setReference(e.target.value)} /></div>
              </div>
              <label className="field-label" style={{ marginTop: 4 }}>Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving || hasExceedingLine} onClick={save}>{saving ? "Saving…" : "Dispatch"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
