"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createBranchGoodsSettlement, updateBranchGoodsSettlement, getBranchGoodsBalanceForSettlementForm, getBranchStockOptionsAction } from "@/app/actions";
import { fmt, fmtDateInput, unitMoney } from "@/lib/format";
import { computeBranchPaymentEffect } from "@/lib/currencySettlementMath";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Branch = { id: string; name: string };
type StockOption = { productId: string; productName: string; unit: string; available: number; unitCost: number; currency: string };
type Line = { productId: string; quantity: string };
type EditingSettlement = {
  id: string; version: number; branchId: string; date: string; currency: string; notes: string;
  amountCdf: number; amountUsd: number; exchangeRate: number | null;
  lines: { productId: string | null; productName: string; quantity: number; unitCost: number }[];
};

const today = () => fmtDateInput(new Date());
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const EMPTY_LINE: Line = { productId: "", quantity: "" };

// A branch settling what it owes with physical goods instead of cash (2026-09-14) — mirrors
// RecordBranchPaymentForm/PaySupplierForm's exact "Current Outstanding Balance" + "Amount
// Settled CDF/USD/Rate" + "New Outstanding Balance" structure and field order verbatim (same
// visual hierarchy as Supplier Goods Settlement, adapted for Branch): Branch, Date, Current
// Outstanding Balance, Amount Settled (CDF/USD), Exchange Rate, New Outstanding Balance,
// itemized goods returned (optional — moves real inventory, Branch Stock -> Central Stock, only
// when present), Notes. computeBranchPaymentEffect is the SAME function
// createBranchGoodsSettlement/updateBranchGoodsSettlement call server-side to decide the real
// effect, so this preview can never disagree with what actually gets saved.
export default function RecordBranchGoodsSettlementForm({ branches, settlement, trigger }: {
  branches: Branch[]; settlement?: EditingSettlement; trigger?: React.ReactNode;
}) {
  const router = useRouter();
  const editing = !!settlement;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [branchId, setBranchId] = useState(settlement?.branchId ?? branches[0]?.id ?? "");
  const [date, setDate] = useState(settlement?.date ?? today());
  const [amountCdf, setAmountCdf] = useState(settlement ? String(settlement.amountCdf) : "");
  const [amountUsd, setAmountUsd] = useState(settlement ? String(settlement.amountUsd) : "");
  const [exchangeRate, setExchangeRate] = useState(settlement?.exchangeRate ? String(settlement.exchangeRate) : "");
  const [notes, setNotes] = useState(settlement?.notes ?? "");
  const [linesOpen, setLinesOpen] = useState(!!settlement?.lines.length);
  const [lines, setLines] = useState<Line[]>(
    settlement?.lines.length ? settlement.lines.map((l) => ({ productId: l.productId ?? "", quantity: String(l.quantity) })) : [{ ...EMPTY_LINE }]
  );
  const [balanceData, setBalanceData] = useState<{ branchId: string; balanceCdf: number; balanceUsd: number; currentRate: number | null } | null>(null);
  const [options, setOptions] = useState<{ branchId: string; rows: StockOption[] } | null>(null);

  // Balance re-fetched EVERY time branchId changes (never carried over from a previously
  // selected branch, never stale global state) — the guard on `balance` below (comparing
  // balanceData.branchId to the CURRENT branchId) additionally ensures a slow response for a
  // branch the user has already navigated away from is never shown against the wrong branch.
  useEffect(() => {
    if (!open || !branchId) return;
    let cancelled = false;
    getBranchGoodsBalanceForSettlementForm(branchId)
      .then((b) => {
        if (cancelled) return;
        setBalanceData({ branchId, ...b });
        // Prefill only — a convenience default from the company-wide exchange rate timeline,
        // never forced. Only applies once, when no rate has been typed/loaded yet (editing an
        // existing settlement keeps ITS OWN historical rate, never silently replaced by today's).
        if (!editing && !exchangeRate && b.currentRate) setExchangeRate(String(b.currentRate));
      })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, branchId]);

  useEffect(() => {
    if (!open || !branchId) return;
    let cancelled = false;
    getBranchStockOptionsAction(branchId)
      .then((rows) => {
        if (cancelled) return;
        setOptions({ branchId, rows });
      })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [open, branchId]);

  const balance = balanceData?.branchId === branchId ? balanceData : null;
  const balanceLoading = open && !!branchId && !balance;
  const rows = options?.branchId === branchId ? options.rows : null;
  const cdfVal = parseNum(amountCdf), usdVal = parseNum(amountUsd), rateVal = parseNum(exchangeRate);

  // THE canonical calculation (2026-09-14) — the SAME function createBranchGoodsSettlement/
  // updateBranchGoodsSettlement, Branch Payment's own preview, and Branch Goods Settlement Detail
  // all trace back to. The current outstanding balance is informational only; a settlement is
  // never capped by it, so settling more than what's owed simply crosses zero — never clamped,
  // never Math.abs()'d.
  const effect = balance ? computeBranchPaymentEffect(balance.balanceCdf, balance.balanceUsd, cdfVal, usdVal, rateVal || null) : null;
  const afterCdf = effect?.afterCdf ?? null;
  const afterUsd = effect?.afterUsd ?? null;

  function updateLine(i: number, patch: Partial<Line>) {
    setLines((p) => p.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  }

  // Client-side stock check — purely a fast, immediate-feedback mirror of the SAME rule the
  // server enforces authoritatively (checkBranchGoodsSettlementStock in lib/distribution.ts).
  // This can never be the real gate — see createBranchGoodsSettlement/updateBranchGoodsSettlement's
  // own server-side re-check for why a stale browser snapshot must never be trusted alone.
  const exceedingLine = (l: Line): StockOption | null => {
    if (!l.productId || !rows) return null;
    const qty = parseNum(l.quantity);
    if (qty <= 0) return null;
    const opt = rows.find((r) => r.productId === l.productId);
    return opt && qty > opt.available ? opt : null;
  };
  const hasExceedingLine = lines.some((l) => exceedingLine(l) !== null);
  const validLines = lines.filter((l) => l.productId && parseNum(l.quantity) > 0);
  const linesTotal = validLines.reduce((a, l) => {
    const opt = rows?.find((r) => r.productId === l.productId);
    return a + parseNum(l.quantity) * (opt?.unitCost ?? 0);
  }, 0);

  function reset() {
    setBranchId(branches[0]?.id ?? ""); setDate(today()); setAmountCdf(""); setAmountUsd(""); setExchangeRate("");
    setNotes(""); setLines([{ ...EMPTY_LINE }]); setLinesOpen(false);
    setError(null);
  }

  async function save() {
    setError(null);
    if (!branchId) { setError("Branch is required."); return; }
    if (cdfVal <= 0 && usdVal <= 0) { setError("Enter a CDF amount, a USD amount, or both."); return; }
    if (rateVal <= 0) { setError("Enter the exchange rate."); return; }
    for (const l of validLines) {
      const over = exceedingLine(l);
      if (over) { setError(`Insufficient Branch Stock for ${over.productName}. Available: ${fmt(over.available)} ${over.unit}.`); return; }
    }
    setSaving(true);
    try {
      const input = {
        branchId, date, currency: "CDF", notes,
        amountCdf: cdfVal, amountUsd: usdVal, exchangeRate: rateVal,
        lines: validLines.map((l) => {
          const opt = rows?.find((r) => r.productId === l.productId);
          return { productId: l.productId, productName: opt?.productName ?? "", quantity: parseNum(l.quantity) };
        }),
      };
      const res = editing ? await updateBranchGoodsSettlement({ ...input, id: settlement.id, version: settlement.version }) : await createBranchGoodsSettlement(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Settlement updated" : "Settlement created as draft", "Submit it for approval when ready");
        router.refresh();
      } else setError(res.error ?? "Could not save settlement.");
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
      {trigger ? (
        <span onClick={() => setOpen(true)}>{trigger}</span>
      ) : editing ? (
        <button className="icon-btn" title="Edit settlement" aria-label="Edit settlement" onClick={() => setOpen(true)}><Icon name="edit" size={15} /></button>
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="truck" className="ico" size={16} />Goods Settlement</button>
      )}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 640 }}>
            <div className="modal-head"><Icon name="truck" size={20} stroke={2} /><h3>{editing ? "Edit Goods Settlement" : "Goods Settlement"}</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Branch</label>
                  <select className="field" value={branchId} onChange={(e) => { setBranchId(e.target.value); setLines([{ ...EMPTY_LINE }]); }}>
                    {branches.length === 0 && <option value="">No branches available</option>}
                    {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </div>
                <div className="fg" style={{ maxWidth: 150 }}><label className="field-label">Date</label>
                  <input type="date" className="field num" value={date} onChange={(e) => setDate(e.target.value)} /></div>
              </div>

              <div style={{ marginTop: 10, marginBottom: 4 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: ".04em", marginBottom: 6 }}>CURRENT OUTSTANDING BALANCE</div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
                  <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
                    <div style={{ fontSize: 10.5, color: "var(--muted)" }}>CDF</div>
                    <div className="num" style={{ fontSize: 15, fontWeight: 700 }}>
                      {balanceLoading ? "…" : balance ? fmt(balance.balanceCdf) : "—"}
                    </div>
                  </div>
                  <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: "8px 10px" }}>
                    <div style={{ fontSize: 10.5, color: "var(--muted)" }}>USD</div>
                    <div className="num" style={{ fontSize: 15, fontWeight: 700 }}>
                      {balanceLoading ? "…" : balance ? `$${fmt(balance.balanceUsd, 2)}` : "—"}
                    </div>
                  </div>
                </div>
              </div>

              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginTop: 14, marginBottom: 6, letterSpacing: ".04em" }}>
                AMOUNT SETTLED — enter CDF, USD, or both in the same settlement
              </div>
              <div className="field-row" style={{ marginBottom: 10 }}>
                <div className="fg"><label className="field-label">Amount Settled (CDF)</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => { setAmountCdf(e.target.value); setError(null); }} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Amount Settled (USD)</label>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => { setAmountUsd(e.target.value); setError(null); }} placeholder="0" /></div></div>
              </div>
              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                  <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => { setExchangeRate(e.target.value); setError(null); }} placeholder="e.g. 2290" /></div></div>
                <div />
              </div>

              {/* Both currencies' effects are shown live, always — never hidden, never combined
                  into a single blended number, never Math.abs()'d. A settlement greater than the
                  outstanding balance is always allowed — the projected balance can and should
                  cross zero to show that clearly. */}
              {balance && (cdfVal > 0 || usdVal > 0) && rateVal > 0 && (
                <div className="review-block" style={{ margin: "0 0 16px" }}>
                  <div className="review-line"><span className="rl">New Outstanding Balance (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(afterCdf ?? 0)}</span></div>
                  <div className="review-line"><span className="rl">New Outstanding Balance (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>${fmt(afterUsd ?? 0, 2)}</span></div>
                </div>
              )}

              <button type="button" className="btn" style={{ marginBottom: 10 }} onClick={() => setLinesOpen((v) => !v)}>
                <Icon name="chevronDown" className="ico" size={14} style={{ transform: linesOpen ? "rotate(180deg)" : undefined }} />
                {linesOpen ? "Hide" : "Itemize"} goods returned (optional)
              </button>

              {linesOpen && (
                <div style={{ marginTop: 4 }}>
                  <label className="field-label">Products &amp; Quantity</label>
                  {lines.map((l, i) => {
                    const opt = rows?.find((r) => r.productId === l.productId);
                    const over = exceedingLine(l);
                    const rowTotal = opt ? parseNum(l.quantity) * opt.unitCost : 0;
                    return (
                      <div key={i} className="card" style={{ padding: 10, marginBottom: 8, background: "var(--surface-2)", ...(over ? { borderColor: "var(--crit)" } : {}) }}>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 90px 30px", gap: 8, alignItems: "center" }}>
                          <select className="field" value={l.productId} onChange={(e) => updateLine(i, { productId: e.target.value })} disabled={!rows}>
                            <option value="">{rows ? "Select product…" : "Loading branch stock…"}</option>
                            {(rows ?? []).filter((r) => r.available > 0 || r.productId === l.productId).map((r) => (
                              <option key={r.productId} value={r.productId}>{r.productName} — {fmt(r.available)} {r.unit} available</option>
                            ))}
                          </select>
                          <input className="field num" placeholder="Qty" value={l.quantity} onChange={(e) => updateLine(i, { quantity: e.target.value })} style={over ? { borderColor: "var(--crit)", color: "var(--crit)" } : undefined} />
                          <button type="button" className="rm-line" onClick={() => setLines((p) => p.filter((_, j) => j !== i))}><Icon name="x" size={15} /></button>
                        </div>
                        {over ? (
                          <div style={{ fontSize: 11.5, color: "var(--crit)", marginTop: 6, fontWeight: 600 }}>
                            Insufficient Branch Stock. Available: {fmt(over.available)} {over.unit} — requested {fmt(parseNum(l.quantity))} {over.unit}.
                          </div>
                        ) : opt && (
                          <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6 }}>
                            Available: {fmt(opt.available)} {opt.unit} · Unit Cost: {unitMoney(opt.unitCost, opt.currency as "CDF" | "USD")} · Total: {unitMoney(rowTotal, opt.currency as "CDF" | "USD")}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  <button type="button" className="add-line" onClick={() => setLines((p) => [...p, { ...EMPTY_LINE }])}><Icon name="plus" size={15} stroke={2.2} />Add Product</button>
                  {linesTotal > 0 && (
                    <div style={{ fontSize: 11.5, color: "var(--muted)", margin: "6px 0 0" }}>
                      Goods Returned total: {unitMoney(linesTotal, (rows?.[0]?.currency ?? "CDF") as "CDF" | "USD")} — purely descriptive, doesn&apos;t affect the settlement amount on its own.
                    </div>
                  )}
                </div>
              )}

              <label className="field-label" style={{ marginTop: 14 }}>Notes</label>
              <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving || hasExceedingLine} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Save as Draft"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
