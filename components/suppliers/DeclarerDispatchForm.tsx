"use client";
import { previewFifoDraws, fifoLineCost, type FifoDrawable } from "@/lib/declarerFifo";
import { declarerPurchasePriceLabel } from "@/lib/inventoryExport";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createDeclarerDispatch, updateDeclarerDispatch, getDeclarerStockOptionsAction } from "@/app/actions";
import { fmt, todayInZone, unitMoney, money } from "@/lib/format";
import { isNextRedirectError } from "@/lib/nextRedirect";
import DriverForm from "@/components/inventory/DriverForm";
import DriverDetailModal from "@/components/inventory/DriverDetailModal";
import TransportSection, { EMPTY_TRANSPORT_DRAFT, transportDraftFrom, type ExistingTransport, type TransportDraft } from "./TransportSection";
import { lineTransportFromPerUnit, lineTransportPerUnit } from "@/lib/lineTransport";
import { dispatchSummaryTotals, dispatchLineInCurrency } from "@/lib/dispatchSummary";
import DateFieldError from "@/components/shared/DateFieldError";

type Declarer = { id: string; name: string };
type Driver = { id: string; name: string; driverNo: string; status: string; notes: string };
type StockOption = { productId: string; productName: string; unit: string; available: number; landedCost: number; currency: string; layers: FifoDrawable[] };
// transportPerUnit — this line's transport PER UNIT, in the form's selected transaction currency
// (2026-09-25 "transport must multiply by quantity"). The line's stored amount is quantity ×
// transportPerUnit, derived by the SAME lineTransportFromPerUnit the server applies
// (resolveLineTransportAmount, app/actions.ts) — the preview here can never disagree with what
// is saved. Never part of the goods value/unit cost, which stay server-derived.
type Line = { productId: string; quantity: string; transportPerUnit: string };
type EditingDispatch = {
  id: string; declarerId: string; driverId: string | null; date: string; arrivalDate: string | null;
  reference: string; notes: string; exchangeRate?: number | null;
  // true = approved & locked: editable through the protected reconciliation (stock re-validated, transport updated in place, fully audited).
  approved?: boolean;
  lines: { productId: string; productName: string; quantity: number; unitCost: number; currency: string; transportCost?: number }[];
  transports?: ExistingTransport[];
};

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const EMPTY_LINE: Line = { productId: "", quantity: "", transportPerUnit: "" };
const sym = (c: "CDF" | "USD") => (c === "USD" ? "$" : "FC");
// Editing: the stored line amount shown back as its per-unit figure (lineTransportPerUnit, the
// canonical inverse of lineTransportFromPerUnit), so re-saving an untouched line stores the same amount.
const perUnitOf = (transportCost: number | undefined, quantity: number) => (transportCost && quantity > 0 ? String(lineTransportPerUnit(transportCost, quantity)) : "");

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
export default function DeclarerDispatchForm({ declarers, drivers, dispatch, trigger, canRecordTransport = false, currentRate = null, tz }: {
  declarers: Declarer[]; drivers: Driver[]; dispatch?: EditingDispatch; trigger?: React.ReactNode; canRecordTransport?: boolean;
  // The company's current FC/$ rate (getCurrentExchangeRate) — the ONE rate every dispatch value
  // is expressed in the other currency at (see lib/dispatchSummary.ts). null = a line whose landed
  // cost is in the other currency shows "—" and the total is withheld, never a guessed rate.
  currentRate?: number | null; tz: string;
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
  // The TRANSACTION currency of this dispatch's monetary section (2026-09-25 "currency selection
  // must control all form numbers"): transport per unit, total transport and the grand total are
  // all in this one currency, and it is what the Transport obligation is saved in. Goods are
  // COSTED in each line's own landed-cost currency (server-derived — what is stored and what
  // Central Stock costing reads) but DISPLAYED and totalled here in the selected currency at the
  // company rate (dispatchLineInCurrency, 2026-10-07 — never a mixed table). New dispatch: follows the goods' currency once the
  // declarer's stock loads (see txCurrency below) unless the user picks one; editing: the
  // dispatch's own recorded transport currency.
  const [transportDraft, setTransportDraft] = useState<TransportDraft>(transportDraftFrom(dispatch?.transports, "CDF"));
  // Until the user picks a currency on a NEW dispatch, the selected currency is derived from the
  // goods (see `txCurrency` below) — a derived value, not state, so there is no effect-driven setState.
  const [currencyTouched, setCurrencyTouched] = useState(!!dispatch?.transports?.some((t) => t.lineAllocated));
  const [reference, setReference] = useState(dispatch?.reference ?? "");
  // Exchange Rate (FC per $1) saved on THIS dispatch as its historical snapshot. New: prefilled from the active Finance rate and editable; editing: the dispatch's own saved rate.
  const [rate, setRate] = useState(dispatch ? (dispatch.exchangeRate ? String(dispatch.exchangeRate) : "") : currentRate ? String(currentRate) : ""); // editing: ONLY the dispatch's own saved rate — a blank stays blank (saved as-is), today's rate is never put on an existing record
  const [notes, setNotes] = useState(dispatch?.notes ?? "");
  const [lines, setLines] = useState<Line[]>(
    dispatch?.lines.length ? dispatch.lines.map((l) => ({ productId: l.productId, quantity: String(l.quantity), transportPerUnit: perUnitOf(l.transportCost, l.quantity) })) : [{ ...EMPTY_LINE }]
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

  // The transaction currency: what the user selected, or — for a new dispatch where nothing has
  // been picked yet — the goods' own currency (the declarer's landed-cost pool), never a silent
  // "CDF" while the prices show "$". This ONE value labels every monetary field of the products
  // section and is what the line-allocated Transport is saved in.
  const txCurrency: "CDF" | "USD" = currencyTouched || !rows || rows.length === 0 ? transportDraft.currency : (rows[0].currency === "USD" ? "USD" : "CDF");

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
    // An approved dispatch's own quantities are already out of the declarer's stock, so they count as still available to it.
    const own = dispatch?.approved ? dispatch.lines.filter((x) => x.productId === l.productId).reduce((a, x) => a + x.quantity, 0) : 0;
    return opt && qty > opt.available + own ? opt : null;
  };
  const hasExceedingLine = lines.some((l) => exceedingLine(l) !== null);

  function reset() {
    setDeclarerId(declarers[0]?.id ?? ""); setDriverId(""); setDate(todayInZone(tz)); setArrivalDate("");
    setReference(""); setRate(currentRate ? String(currentRate) : ""); setNotes(""); setLines([{ ...EMPTY_LINE }]); setTransportDraft(EMPTY_TRANSPORT_DRAFT); setCurrencyTouched(false);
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
    const rateNum = rate.trim() === "" ? null : Number(rate.replace(/,/g, ""));
    if (rateNum !== null && !(Number.isFinite(rateNum) && rateNum > 0)) { setError("Enter a valid exchange rate (FC per $1), or leave it blank to use the active Finance rate."); return; }
    setSaving(true);
    try {
      const input = {
        declarerId, driverId, date, arrivalDate: arrivalDate || undefined, exchangeRate: rateNum,
        transport: canRecordTransport ? { transporterName: transportDraft.transporterName.trim(), currency: txCurrency } : undefined,
        reference, notes,
        lines: validLines.map((l) => {
          const opt = rows?.find((r) => r.productId === l.productId);
          // Per-unit only — the server multiplies by quantity itself (never a client-computed total).
          return { productId: l.productId, quantity: parseNum(l.quantity), unitCost: opt?.landedCost ?? 0, currency: opt?.currency ?? "USD", transportPerUnit: canRecordTransport ? parseNum(l.transportPerUnit) : undefined };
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
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="transfer" size={20} stroke={2} />
              <div className="ws-title"><h3>{editing ? "Edit Declarer Dispatch" : "Declarer Dispatch"}</h3></div>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            {/* 2026-10-06: the same .txf section / lined-table design as Record Purchase (app/globals.css).
                Presentation only — fields, stock checks, calculations and the save logic are untouched. */}
            <div className="modal-body txf">
              {dispatch?.approved && <div className="notice" style={{ margin: "0 0 14px" }}><Icon name="info" className="ico" size={18} /><div><b>This dispatch is approved.</b> Your changes are reconciled with Central Stock (it cannot go negative), the declarer stock and the linked transport obligation (already-paid transport is protected), keep its number, creator and approval, and are recorded in the audit log with the old and new values. If anything cannot be applied safely, nothing is changed.</div></div>}
              {/* DRIVER DETAILS (2026-09-14 "declarer dispatch: add driver details only"; simplified
                  2026-10-09) — pure shipment metadata attached to this dispatch, never read by any
                  accounting/inventory calculation (see resolveDeclarerDispatchDriver in
                  app/actions.ts). The Driver / Transporter selection is the single source of the
                  driver's details: the server snapshots the selected Driver record's name and phone
                  onto the dispatch (never trusted from the client), so the separate name display
                  and the trip-advance inputs are gone — the Phone No. stays as a read-only
                  confirmation of the chosen driver. A dispatch saved earlier with a trip advance
                  keeps it (the update never writes those fields); it still shows on the saved
                  dispatch's detail and print. Changing a driver's own master data happens only on
                  the Drivers management page (DriverForm). */}
              <section className="txf-section">
                <div className="txf-section-head"><h4>Driver Details</h4>
                  {/* Always available — a new driver can be added on the fly without leaving this
                      form, and is auto-selected (see onCreated). */}
                  <DriverForm onCreated={setDriverId} trigger={<button type="button" className="mini-btn"><Icon name="plus" size={13} stroke={2.2} className="ico" />Add driver</button>} />
                </div>
                {/* One aligned two-column row: the Driver / Transporter select and, read-only, the
                    chosen driver's Phone No. (derived from the Driver record, never editable here). */}
                <div className="field-row txf-grid txf-grid-2" style={{ marginBottom: 0 }}>
                  <div className="fg">
                    <label className="field-label">Driver / Transporter</label>
                    <select className="field" value={driverId} onChange={(e) => setDriverId(e.target.value)} disabled={drivers.length === 0}>
                      <option value="">{drivers.length === 0 ? "No drivers yet — add one first" : "Select driver…"}</option>
                      {drivers.map((d) => <option key={d.id} value={d.id}>{d.name}{d.driverNo ? ` — ${d.driverNo}` : ""}</option>)}
                    </select>
                  </div>
                  <div className="fg"><label className="field-label">Phone No.</label>
                    <input className="field num" value={drivers.find((d) => d.id === driverId)?.driverNo ?? ""} placeholder="—" readOnly disabled /></div>
                </div>

                {(() => {
                  const selectedDriver = drivers.find((d) => d.id === driverId);
                  if (!selectedDriver) return null;
                  return (
                    <div style={{ marginTop: 8 }}>
                      <button type="button" onClick={() => setViewingDriver(true)} style={{ marginTop: 8, fontSize: 11.5, color: "var(--brand)", background: "none", border: "none", padding: 0, cursor: "pointer", textDecoration: "underline" }}>View full driver details</button>
                    </div>
                  );
                })()}
                {viewingDriver && (() => {
                  const selectedDriver = drivers.find((d) => d.id === driverId);
                  return selectedDriver ? <DriverDetailModal driver={selectedDriver} onClose={() => setViewingDriver(false)} /> : null;
                })()}
              </section>

              {canRecordTransport && <TransportSection existing={dispatch?.transports} />}

              <section className="txf-section">
              <div className="txf-section-head"><h4>Dispatch Information</h4></div>
              <div className="field-row txf-grid">
                <div className="fg"><label className="field-label">Dispatch Date</label>
                  <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
                <div className="fg"><label className="field-label">Arrival Date (optional)</label>
                  <input type="date" className="field num" value={arrivalDate} onChange={(e) => setArrivalDate(e.target.value)} /></div>
              </div>

              {/* Existing Declarer Dispatch form — unchanged from before Driver Details was added. */}
              <div className="field-row">
                <div className="fg"><label className="field-label">Declarer</label>
                  <select className="field" value={declarerId} disabled={!!dispatch?.approved} title={dispatch?.approved ? "The declarer of an approved dispatch can't be changed" : undefined} onChange={(e) => { setDeclarerId(e.target.value); setLines([{ ...EMPTY_LINE }]); }}>
                    {declarers.length === 0 && <option value="">No declarers yet</option>}
                    {declarers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </div>
              </div>

              <div className="notice txf-info">
                <Icon name="info" className="ico" size={16} />
                <div>Destination is always Central Stock — no supplier or declarer balance or payment is created.</div>
              </div>
              </section>

              {/* Same table shape as the Purchase form's products table. Product options, the stock
                  check and the server-derived unit cost are exactly what they were as cards; the
                  only new input is each line's own Transport. */}
              {(() => {
                const tCur = txCurrency;
                const rate = currentRate && currentRate > 0 ? currentRate : null;
                // FIFO (2026-11-16): each line is priced from the layers it would ACTUALLY take — the oldest first, lines of the same product in order — exactly as the server will cost it, never one average for the product.
                const qtysByProduct = new Map<string, number[]>();
                for (const l of lines) if (l.productId) qtysByProduct.set(l.productId, [...(qtysByProduct.get(l.productId) ?? []), parseNum(l.quantity)]);
                const drawn = new Map<string, ReturnType<typeof previewFifoDraws>>();
                for (const [pid, qs] of qtysByProduct) drawn.set(pid, previewFifoDraws(rows?.find((r) => r.productId === pid)?.layers ?? [], qs));
                const seenIdx = new Map<string, number>();
                const computed = lines.map((l) => {
                  const opt = rows?.find((r) => r.productId === l.productId);
                  const qty = parseNum(l.quantity);
                  const started = !!opt && qty > 0;
                  const idx = seenIdx.get(l.productId) ?? 0; seenIdx.set(l.productId, idx + 1);
                  const fifo = started ? fifoLineCost(drawn.get(l.productId)?.[idx]?.draws ?? [], rate) : null;
                  const unit = fifo && fifo.ok ? fifo.unitCost : (opt?.landedCost ?? 0);
                  const cur = ((fifo && fifo.ok ? fifo.currency : opt?.currency) ?? "USD") as "CDF" | "USD";
                  const goods = started ? qty * unit : 0;
                  const transportPerUnit = canRecordTransport && started ? parseNum(l.transportPerUnit) : 0;
                  // Line transport = quantity × per unit — the same canonical helper the server saves with.
                  const transport = lineTransportFromPerUnit(qty, transportPerUnit);
                  // Every figure of this line in the SELECTED currency (see dispatchLineInCurrency).
                  const shown = dispatchLineInCurrency({ landedCost: unit, currency: cur, quantity: qty, transport, transportCurrency: tCur }, tCur, rate);
                  // Purchase price (2026-11-17) of exactly the layers this line draws — the supplier's price per unit, no fee, no transport — beside the landed cost; a range when the layers differ, never one invented price.
                  const drawnLayerKeys = new Set((started ? (drawn.get(l.productId)?.[idx]?.draws ?? []) : []).map((d) => d.layerKey));
                  const purchaseLabel = started && opt ? declarerPurchasePriceLabel({ unitCost: 0, currency: opt.currency, layers: opt.layers.filter((x) => drawnLayerKeys.has(x.key)).map((x) => ({ remaining: x.remaining, valueRemaining: 0, currency: x.currency, costKnown: x.costKnown, unitCost: x.purchaseUnitCost })) }) : null;
                  return { opt, qty, started, cur, goods, transportPerUnit, transport, shown, unit, purchaseLabel, fifoNote: fifo && fifo.ok && fifo.mixedCurrency ? "mixed currencies" : null };
                });
                const startedRows = computed.filter((c) => c.started);
                const sourceCurrencies = [...new Set(startedRows.map((c) => c.cur))];
                const transportTotal = startedRows.reduce((a, c) => a + c.transport, 0);
                // Every total in ONE currency through the one rule dispatch values already use for
                // the other currency (dispatchSummaryTotals: the company rate via convertOneWay) —
                // the footer's Value FC / Value $ totals and the summary below read the SAME helper,
                // so they can never disagree, and transport is added exactly once (per line, in its
                // own currency, converted only if the target differs).
                const summaryLines = startedRows.map((c) => ({ currency: c.cur, goods: c.goods, transportCurrency: tCur, transport: c.transport }));
                const summary = dispatchSummaryTotals(summaryLines, tCur, rate);
                const S = sym(tCur);
                return (
                  <section className="txf-section">
                    <div className="txf-section-head">
                      <label className="field-label" style={{ margin: 0 }}>Products &amp; quantity</label>
                      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                        <label className="field-label" style={{ margin: 0 }} htmlFor="dd-currency">Currency</label>
                        <select id="dd-currency" className="field" style={{ width: "auto" }} value={tCur} onChange={(e) => { setCurrencyTouched(true); setTransportDraft((d) => ({ ...d, currency: e.target.value as "CDF" | "USD" })); }} title="The currency this dispatch's transport and totals are in">
                          <option value="CDF">CDF</option><option value="USD">USD</option>
                        </select>
                        <button type="button" className="mini-btn" onClick={() => setLines((p) => [...p, { ...EMPTY_LINE }])}><Icon name="plus" size={13} stroke={2.2} className="ico" />Add Product</button>
                      </div>
                    </div>
                    <div className="card table-wrap txf-table-wrap">
                      <table className="txf-table">
                        <thead>
                          <tr>
                            <th style={{ width: 30 }}>#</th>
                            <th>Product</th>
                            <th className="num" style={{ width: 90 }}>Qty</th>
                            <th className="num" style={{ width: 110 }}>Price ({S})</th>
                            {canRecordTransport && <th className="num" style={{ width: 120 }}>Transport / Unit ({S})</th>}
                            {canRecordTransport && <th className="num" style={{ width: 120 }}>Total Transport ({S})</th>}
                            <th className="num" style={{ width: 110 }}>Value ({S})</th>
                            <th className="num" style={{ width: 110 }}>Total ({S})</th>
                            <th style={{ width: 36 }}></th>
                          </tr>
                        </thead>
                        <tbody>
                          {lines.map((l, i) => {
                            const c = computed[i];
                            const over = exceedingLine(l);
                            return (
                              <tr key={i}>
                                <td className="t-sub">{i + 1}</td>
                                <td style={{ minWidth: 220 }}>
                                  <select className="field" value={l.productId} onChange={(e) => updateLine(i, { productId: e.target.value })} disabled={!rows} style={over ? { borderColor: "var(--crit)" } : undefined}>
                                    <option value="">{rows ? "Select product…" : "Loading declarer stock…"}</option>
                                    {(rows ?? []).filter((r) => r.available > 0 || r.productId === l.productId).map((r) => (
                                      <option key={r.productId} value={r.productId}>{r.productName} — {fmt(r.available)} {r.unit} available</option>
                                    ))}
                                  </select>
                                  {over && (
                                    <div style={{ fontSize: 11.5, color: "var(--crit)", marginTop: 4, fontWeight: 600 }}>
                                      Insufficient Declarer Stock. Available: {fmt(over.available)} {over.unit} — requested {fmt(parseNum(l.quantity))} {over.unit}.
                                    </div>
                                  )}
                                </td>
                                <td className="num"><input className="field num" placeholder="0" value={l.quantity} onChange={(e) => updateLine(i, { quantity: e.target.value })} style={over ? { borderColor: "var(--crit)", color: "var(--crit)" } : undefined} /></td>
                                {/* Price / Value / Total in the SELECTED currency. The source landed cost (its own
                                    currency) is kept as the cell's tooltip — labelled source information, never
                                    shown beside the active amount. */}
                                <td className="num" title={c.opt ? `Declarer Unit Cost (source): ${unitMoney(c.unit, c.cur)} = FIFO landed cost of the oldest units this line takes${c.opt.layers[0]?.purchaseUnitCost != null ? ` (the oldest layer's purchase price: ${unitMoney(c.opt.layers[0].purchaseUnitCost, (c.opt.layers[0].currency === "USD" ? "USD" : "CDF"))})` : ""} (supplier price + declaration fee + purchase transport)${c.fifoNote ? " — stock bought in both currencies, the other currency at its own saved rate" : ""}${c.shown.converted ? ` — shown in ${tCur} at the company rate` : ""}; once approved, the goods enter Central Stock at this plus this line's own transport per unit — not editable here` : undefined}>{c.opt && c.shown.price != null ? unitMoney(c.shown.price, tCur) : "—"}{c.purchaseLabel && c.purchaseLabel !== "—" && <div className="txf-cell-note">Purchase price {c.purchaseLabel}</div>}</td>
                                {canRecordTransport && <td className="num"><div className="cur-input"><span className="pre">{sym(tCur)}</span><input className="num" inputMode="decimal" placeholder="0" value={l.transportPerUnit} onChange={(e) => updateLine(i, { transportPerUnit: e.target.value })} aria-label="Transport per unit" /></div></td>}
                                {canRecordTransport && <td className="num" title={c.started ? `${fmt(c.qty)} × ${unitMoney(c.transportPerUnit, tCur)}` : undefined}>{c.started && c.transport > 0 ? money(c.transport, tCur) : "—"}</td>}
                                <td className="num" title={c.started && c.shown.converted ? `Goods: ${money(c.goods, c.cur)} (source), shown in ${tCur}` : undefined}>{c.started && c.shown.goods != null ? fmt(c.shown.goods, tCur === "USD" ? 2 : 0) : "—"}</td>
                                <td className="num" title="Value + total transport, in the selected currency">{c.started && c.shown.total != null ? fmt(c.shown.total, tCur === "USD" ? 2 : 0) : "—"}</td>
                                <td><button type="button" className="rm-line" onClick={() => setLines((p) => p.filter((_, j) => j !== i))}><Icon name="x" size={15} /></button></td>
                              </tr>
                            );
                          })}
                        </tbody>
                        {startedRows.length > 0 && (
                          <tfoot>
                            <tr className="report-totals-row">
                              <td colSpan={2}>TOTAL</td>
                              <td className="num">{fmt(startedRows.reduce((a, c) => a + c.qty, 0))}</td>
                              <td></td>
                              {canRecordTransport && <td></td>}
                              {canRecordTransport && <td className="num">{money(transportTotal, tCur)}</td>}
                              <td className="num" title="Total goods value">{summary.goods != null ? money(summary.goods, tCur) : "—"}</td>
                              <td className="num">{summary.grandTotal != null ? money(summary.grandTotal, tCur) : "—"}</td>
                              <td></td>
                            </tr>
                          </tfoot>
                        )}
                      </table>
                    </div>
                    {startedRows.length > 0 && (
                      <div className="review-block" style={{ marginTop: 10 }}>
                        <div className="review-line"><span className="rl">Currency</span><span className="rv">{tCur}</span></div>
                        <div className="review-line"><span className="rl">Total Amount (goods)</span><span className="rv num">{summary.goods != null ? money(summary.goods, tCur) : "—"}</span></div>
                        {canRecordTransport && <div className="review-line"><span className="rl">Total Transport</span><span className="rv num">{money(transportTotal, tCur)}</span></div>}
                        <div className="review-line"><span className="rl" style={{ fontWeight: 700 }}>Grand Total</span><span className="rv num" style={{ fontWeight: 700 }}>{summary.grandTotal != null ? money(summary.grandTotal, tCur) : "—"}</span></div>
                        {summary.converted && summary.rate != null && (
                          <div className="t-sub" style={{ padding: "6px 0" }}>Goods valued in {sourceCurrencies.filter((c) => c !== tCur).join(", ")} are shown in {tCur} at the company rate of {fmt(summary.rate)} FC per $1 — the rate captured on this dispatch when it is approved, which Central Stock then uses for its transport and landed cost; the lines themselves keep their own landed-cost currency.</div>
                        )}
                        {summary.grandTotal == null && (
                          <div className="t-sub" style={{ padding: "6px 0", color: "var(--crit)" }}>No company exchange rate is set, so goods valued in {summary.unconvertible.join(", ")} can&apos;t be expressed in {tCur} and the total can&apos;t be calculated — and a dispatch whose transport or goods need a conversion can&apos;t be approved until a rate is set. Set the rate in Settings, or select {summary.unconvertible[0]} to total in that currency.</div>
                        )}
                      </div>
                    )}
                  </section>
                );
              })()}

              <section className="txf-section">
              <div className="txf-section-head"><h4>Reference &amp; Notes</h4></div>
              <div className="field-row">
                <div className="fg"><label className="field-label" htmlFor="dd-rate">Exchange Rate (FC per $1)</label><div className="cur-input"><span className="pre">FC/$</span><input id="dd-rate" className="num" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="Active Finance rate" /></div><div className="t-sub">Saved on this dispatch as its historical rate — a later change to the Finance rate never alters it.</div></div>
                <div className="fg"><label className="field-label">Reference (optional)</label><input className="field" value={reference} onChange={(e) => setReference(e.target.value)} /></div>
              </div>
              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
              </section>
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving || hasExceedingLine} onClick={save}>{saving ? "Saving…" : "Dispatch"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
