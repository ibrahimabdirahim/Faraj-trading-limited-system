"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createBranchToBranchPayment, getBranchGoodsBalanceForForm } from "@/app/actions";
import { fmt, todayInZone } from "@/lib/format";
import { computeBranchToBranchEffect, convertOneWay } from "@/lib/currencySettlementMath";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import DateFieldError from "@/components/shared/DateFieldError";

type Branch = { id: string; name: string };
type Balance = { branchId: string; balanceCdf: number; balanceUsd: number; currentRate: number | null };

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const METHODS = ["Cash", "Bank", "Mobile Money"];
const signed = (n: number, digits = 0) => `${n < 0 ? "-" : ""}${fmt(Math.abs(n), digits)}`;

// One live balance card (red = FROM, green = TO). `eq` is the informational USD equivalent of the
// CDF balance at the rate in play — display only.
function BalanceCard({ label, bal, tone, eq }: { label: string; bal: Balance | undefined; tone: "from" | "to"; eq: number | null }) {
  const bg = tone === "from" ? "var(--crit-soft)" : "var(--good-soft)", fg = tone === "from" ? "var(--crit)" : "var(--good)";
  const usdShown = eq ?? bal?.balanceUsd ?? 0;
  return (
    <div style={{ display: "flex", gap: 12, alignItems: "center", background: bg, borderRadius: 10, padding: "12px 14px" }}>
      <div className="kpi-ico" style={{ background: "transparent", color: fg }}><Icon name="coins" size={22} /></div>
      <div>
        <div style={{ fontSize: 12, color: "var(--muted)" }}>{label}</div>
        <div className="num" style={{ fontSize: 18, fontWeight: 700, color: fg }}>{bal ? `${signed(bal.balanceCdf)} CDF` : "…"}</div>
        <div className="num" style={{ fontSize: 12, color: "var(--muted)" }}>{bal ? `≈ ${usdShown < 0 ? "-" : ""}$${fmt(Math.abs(usdShown), 2)}` : ""}</div>
      </div>
    </div>
  );
}

// Branch to Branch Payment (2026-09-23) — the same modal structure, fields and balance display as
// the Branch Payment / Give Cash form (RecordBranchPaymentForm), with entirely different
// accounting: ONE internal transfer between TWO branch accounts. Both branches' live Outstanding
// Balances come from getBranchGoodsBalanceForForm (the canonical fold); the "Balance After Payment"
// preview is computeBranchToBranchEffect — THE same function foldBranchGoodsBalance's transfer
// terms and the server's before/after context use, so the preview can never disagree with what
// approval will do. FROM: Current − Transfer = After. TO: Current + Transfer = After.
export default function RecordBranchToBranchPaymentForm({ branches, tz }: { branches: Branch[]; tz: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fromId, setFromId] = useState(branches[0]?.id ?? "");
  const [toId, setToId] = useState(branches[1]?.id ?? "");
  const [date, setDate] = useState(todayInZone(tz));
  const [amountCdf, setAmountCdf] = useState("");
  const [amountUsd, setAmountUsd] = useState("");
  const [exchangeRate, setExchangeRate] = useState("");
  const [method, setMethod] = useState("Cash");
  const [referenceNumber, setReferenceNumber] = useState("");
  const [notes, setNotes] = useState("");
  const [balances, setBalances] = useState<Record<string, Balance>>({});

  // One live balance per selected branch, from the canonical fold — refetched whenever a selector
  // changes, keyed by branchId so a stale response for a previously-selected branch is ignored.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    for (const id of [fromId, toId]) {
      if (!id) continue;
      getBranchGoodsBalanceForForm(id)
        .then((b) => {
          if (cancelled) return;
          setBalances((prev) => ({ ...prev, [id]: { branchId: id, ...b } }));
          if (!exchangeRate && b.currentRate) setExchangeRate(String(b.currentRate));
        })
        .catch((err) => { if (isNextRedirectError(err)) throw err; });
    }
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, fromId, toId]);

  const from = branches.find((b) => b.id === fromId), to = branches.find((b) => b.id === toId);
  const fromBal = balances[fromId], toBal = balances[toId];
  const cdfVal = parseNum(amountCdf), usdVal = parseNum(amountUsd), rateVal = parseNum(exchangeRate);
  const sameBranch = !!fromId && fromId === toId;
  const hasAmount = cdfVal > 0 || usdVal > 0;
  const effect = fromBal && toBal && hasAmount && rateVal > 0
    ? computeBranchToBranchEffect({ cdf: fromBal.balanceCdf, usd: fromBal.balanceUsd }, { cdf: toBal.balanceCdf, usd: toBal.balanceUsd }, cdfVal, usdVal, rateVal)
    : null;
  // Informational USD equivalent of a CDF balance at the rate in play (the typed rate, else the
  // company's current one) — display only, never fed into any effect.
  const approx = (cdf: number, bal: Balance | undefined) => { const r = rateVal || bal?.currentRate || null; const v = convertOneWay(cdf, "CDF", r); return v == null ? null : v; };

  function reset() {
    setFromId(branches[0]?.id ?? ""); setToId(branches[1]?.id ?? ""); setDate(todayInZone(tz)); setAmountCdf(""); setAmountUsd(""); setExchangeRate("");
    setMethod("Cash"); setReferenceNumber(""); setNotes(""); setError(null);
  }

  async function save() {
    setError(null);
    if (!fromId || !toId) { setError("Select both branches."); return; }
    if (sameBranch) { setError("The two branches must be different."); return; }
    if (!hasAmount) { setError("Enter a CDF amount, a USD amount, or both."); return; }
    if (rateVal <= 0) { setError("Enter the exchange rate."); return; }
    setSaving(true);
    try {
      const res = await createBranchToBranchPayment({ fromBranchId: fromId, toBranchId: toId, date, amountCdf: cdfVal, amountUsd: usdVal, exchangeRate: rateVal, method, referenceNumber, notes });
      if (res.ok) {
        setOpen(false); reset();
        toast("Branch to Branch Payment recorded", `${from?.name} → ${to?.name} · approve it to move both balances`);
        router.refresh();
      } else setError(res.error ?? "Could not save the transfer.");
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
      <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Branch to Branch Payment</button>
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="transfer" size={20} stroke={2} />
              <div><h3 style={{ margin: 0 }}>Branch to Branch Payment</h3><div style={{ fontSize: 12.5, color: "var(--muted)", fontWeight: 400 }}>Transfer value from one branch account to another branch account.</div></div>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">From Branch <span style={{ color: "var(--crit)" }}>*</span></label>
                  <select className="field" value={fromId} onChange={(e) => setFromId(e.target.value)}>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
                <div className="fg"><label className="field-label">To Branch <span style={{ color: "var(--crit)" }}>*</span></label>
                  <select className="field" value={toId} onChange={(e) => setToId(e.target.value)}>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
              </div>
              {sameBranch && <p style={{ color: "var(--crit)", fontSize: 12.5, margin: "0 0 10px" }}>The two branches must be different.</p>}

              <div className="field-row" style={{ marginBottom: 16 }}>
                <BalanceCard label="Current Outstanding Balance" bal={fromBal} tone="from" eq={fromBal ? approx(fromBal.balanceCdf, fromBal) : null} />
                <BalanceCard label="Current Outstanding Balance" bal={toBal} tone="to" eq={toBal ? approx(toBal.balanceCdf, toBal) : null} />
              </div>

              <div className="field-row">
                <div className="fg"><label className="field-label">Payment date <span style={{ color: "var(--crit)" }}>*</span></label>
                  <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
                <div className="fg"><label className="field-label">Reference number</label>
                  <input className="field" value={referenceNumber} onChange={(e) => setReferenceNumber(e.target.value)} placeholder="e.g. B2B-0001 (Optional)" /></div>
              </div>

              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", marginBottom: 6, letterSpacing: ".04em" }}>
                AMOUNT TRANSFERRED — enter CDF, USD, or both in the same payment
              </div>
              <div className="field-row" style={{ marginBottom: 10 }}>
                <div className="fg"><label className="field-label">Amount Transferred (CDF)</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => setAmountCdf(e.target.value)} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">Amount Transferred (USD)</label>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => setAmountUsd(e.target.value)} placeholder="0" /></div></div>
              </div>
              <div className="fg" style={{ marginBottom: 12 }}><label className="field-label">Exchange Rate (FC per $1) <span style={{ color: "var(--crit)" }}>*</span></label>
                <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => setExchangeRate(e.target.value)} placeholder="e.g. 2850" /></div></div>

              <div className="field-row" style={{ marginBottom: 16 }}>
                <div className="fg"><label className="field-label">Payment method</label>
                  <select className="field" value={method} onChange={(e) => setMethod(e.target.value)}>{METHODS.map((m) => <option key={m}>{m}</option>)}</select></div>
                <div className="fg"><label className="field-label">Notes</label>
                  <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Transfer between branches…" /></div>
              </div>

              {/* THE most important section — both branches' balances, live, from the one shared
                  effect function. FROM: Current − Transfer = After. TO: Current + Transfer = After. */}
              <div className="review-block" style={{ background: "var(--brand-soft)", padding: 14, borderRadius: 10 }}>
                <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 10 }}>Balance After Payment (Preview)</div>
                {effect && from && to ? (
                  <div className="field-row">
                    <div style={{ background: "var(--crit-soft)", borderRadius: 8, padding: "10px 12px" }}>
                      <div style={{ fontWeight: 700, color: "var(--crit)", marginBottom: 6 }}>From Branch: {from.name}</div>
                      <div className="review-line"><span className="rl">Current Balance</span><span className="rv num">{signed(fromBal!.balanceCdf)} CDF</span></div>
                      <div className="review-line"><span className="rl">Transfer Amount</span><span className="rv num" style={{ color: "var(--crit)" }}>−{fmt(effect.applied.cdf)} CDF</span></div>
                      <div className="review-line" style={{ borderTop: "1px solid var(--border)", paddingTop: 6, marginTop: 4 }}><span className="rl" style={{ fontWeight: 700 }}>Balance After</span><span className="rv num" style={{ fontWeight: 700 }}>{signed(effect.fromAfterCdf)} CDF</span></div>
                      <div className="review-line"><span className="rl">USD</span><span className="rv num">{signed(fromBal!.balanceUsd, 2)} − {fmt(effect.applied.usd, 2)} = <b>{signed(effect.fromAfterUsd, 2)}</b></span></div>
                    </div>
                    <div style={{ background: "var(--good-soft)", borderRadius: 8, padding: "10px 12px" }}>
                      <div style={{ fontWeight: 700, color: "var(--good)", marginBottom: 6 }}>To Branch: {to.name}</div>
                      <div className="review-line"><span className="rl">Current Balance</span><span className="rv num">{signed(toBal!.balanceCdf)} CDF</span></div>
                      <div className="review-line"><span className="rl">Transfer Amount</span><span className="rv num" style={{ color: "var(--good)" }}>+{fmt(effect.applied.cdf)} CDF</span></div>
                      <div className="review-line" style={{ borderTop: "1px solid var(--border)", paddingTop: 6, marginTop: 4 }}><span className="rl" style={{ fontWeight: 700 }}>Balance After</span><span className="rv num" style={{ fontWeight: 700 }}>{signed(effect.toAfterCdf)} CDF</span></div>
                      <div className="review-line"><span className="rl">USD</span><span className="rv num">{signed(toBal!.balanceUsd, 2)} + {fmt(effect.applied.usd, 2)} = <b>{signed(effect.toAfterUsd, 2)}</b></span></div>
                    </div>
                  </div>
                ) : (
                  <div style={{ fontSize: 12.5, color: "var(--muted)" }}>Enter an amount and the exchange rate to preview both balances.</div>
                )}
              </div>
              {effect && from && to && (
                <div className="notice" style={{ margin: "10px 0 0" }}>
                  <Icon name="info" className="ico" size={16} />
                  <div>This will transfer {usdVal > 0 ? `${fmt(usdVal, 2)} USD` : ""}{usdVal > 0 && cdfVal > 0 ? " + " : ""}{cdfVal > 0 ? `${fmt(cdfVal)} CDF` : ""} ({fmt(effect.applied.cdf)} CDF · ${fmt(effect.applied.usd, 2)} in total) from <b>{from.name}</b> to <b>{to.name}</b>. Both balances move once it is approved.</div>
                </div>
              )}
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving || sameBranch} onClick={save}>{saving ? "Saving…" : "Record Branch to Branch Payment"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
