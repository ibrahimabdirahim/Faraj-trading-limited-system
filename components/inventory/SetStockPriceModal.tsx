"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { fmt, money, unitMoney } from "@/lib/format";
import { setStockPrice } from "@/app/actions";
import { validateNewUnitCost } from "@/lib/stockPriceChange";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// SET NEW PRICE (2026-10-07) — one small dialog for both Central Stock rows and a declarer's stock
// rows (same modal pattern as ConfirmDeleteModal / the Declarer Dispatch detail). It shows the
// CURRENT canonical price the row displays (passed in, never recomputed here), the stock on hand,
// and asks for the new price in the pool's own currency — the currency is shown, never chosen, and
// no conversion happens here. The server re-reads the current price under the stock lock and
// refuses a stale dialog (lib/stockPriceChange.ts); this preview is a courtesy, never the rule.
export default function SetStockPriceModal({ scope, declarerId, declarerName, productId, productName, unit, quantity, currentUnitCost, currency, priceIsSet = true, referenceOnly = false, onClose }: {
  scope: "central" | "declarer"; declarerId?: string; declarerName?: string;
  productId: string; productName: string; unit: string; quantity: number; currentUnitCost: number; currency: "CDF" | "USD";
  // Declarer scope: false = no reference price has been set yet, the current figure is the landed unit cost.
  priceIsSet?: boolean;
  // The current figure is an older reference price the stock is not valued at: entering it again applies it.
  referenceOnly?: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [notes, setNotes] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const next = parseNum(value);
  const inputError = value.trim() ? validateNewUnitCost(next) : null;
  const unchanged = !referenceOnly && value.trim() !== "" && !inputError && Math.abs(next - currentUnitCost) <= 1e-9;
  const canSave = !busy && value.trim() !== "" && !inputError && !unchanged;

  async function save() {
    setBusy(true); setError(null);
    try {
      const res = await setStockPrice({ productId, declarerId: scope === "declarer" ? declarerId : null, unitCost: next, expectedUnitCost: currentUnitCost, notes });
      if (!res.ok) { setError(res.error ?? "Could not set the new price."); return; }
      toast("New price set", `${productName} · ${unitMoney(currentUnitCost, currency)} → ${unitMoney(next, currency)}`);
      onClose(); router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally { setBusy(false); }
  }

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ maxWidth: 460 }}>
        <div className="modal-head"><Icon name="coins" size={20} stroke={2} /><h3>{scope === "declarer" ? "Set New Price — Declarer Stock" : "Set New Price — Central Stock"}</h3>
          <button type="button" className="close" onClick={onClose} aria-label="Close"><Icon name="x" size={18} /></button></div>
        <div className="modal-body">
          <div className="review-block">
            <div className="review-line"><span className="rl">Product</span><span className="rv">{productName}</span></div>
            <div className="review-line"><span className="rl">Stock</span><span className="rv">{scope === "declarer" ? `Declarer Stock — ${declarerName}` : "Central Stock"}</span></div>
            <div className="review-line"><span className="rl">On hand</span><span className="rv num">{fmt(quantity)} {unit}</span></div>
            <div className="review-line"><span className="rl">{scope === "declarer" ? (priceIsSet ? "Current price" : "Current price (landed cost)") : "Current price"}</span><span className="rv num">{unitMoney(currentUnitCost, currency)}</span></div>
            {scope === "central" && <div className="review-line"><span className="rl">Current stock value</span><span className="rv num">{money(quantity * currentUnitCost, currency)}</span></div>}
          </div>
          {referenceOnly && <p className="t-sub" style={{ marginTop: 10 }}>This price was saved as a reference only: the stock is still valued at its purchase cost. Enter it again, or a different price, to apply it to the units on hand.</p>}
          <label className="field-label" htmlFor="set-stock-price-value" style={{ marginTop: 14 }}>New price per {unit || "unit"} ({currency})</label>
          <div className="cur-input"><span className="pre">{currency === "USD" ? "$" : "FC"}</span>
            <input id="set-stock-price-value" className="num" inputMode="decimal" placeholder="0" value={value} autoFocus
              onChange={(e) => { setValue(e.target.value); setError(null); }}
              onKeyDown={(e) => { if (e.key === "Enter" && canSave) save(); }} /></div>
          {inputError && <p className="txf-error" style={{ marginTop: 6 }}>{inputError}</p>}
          {unchanged && <p className="t-sub" style={{ marginTop: 6 }}>That is already the current price.</p>}
          {scope === "central" && !inputError && !unchanged && next > 0 && (
            <div className="review-block" style={{ marginTop: 12, marginBottom: 0 }}>
              <div className="review-line"><span className="rl">New stock value</span><span className="rv num" style={{ fontWeight: 700 }}>{money(quantity * next, currency)}</span></div>
              <div className="review-line"><span className="rl">Change</span><span className="rv num">{(next - currentUnitCost >= 0 ? "+" : "−") + money(Math.abs(quantity * (next - currentUnitCost)), currency)}</span></div>
            </div>
          )}
          <label className="field-label" htmlFor="set-stock-price-notes" style={{ marginTop: 12 }}>Reason (optional)</label>
          <input id="set-stock-price-notes" className="field" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. market revaluation" />
          <p className="t-sub" style={{ marginTop: 10 }}>
            {scope === "central"
              ? "The units on hand are carried at the new price from today; later receipts average against it. Purchases, dispatches and balances are not changed."
              : "The units on hand now are valued at the new price from today, and later dispatches of them record that cost for Central Stock. Dispatches already made, declaration charges, purchases, payments, balances and previous statements are not changed."}
          </p>
          {error && <p className="txf-error" style={{ marginTop: 10 }}>{error}</p>}
        </div>
        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <div className="spacer" />
          <button type="button" className="btn btn-primary" disabled={!canSave} onClick={save}>{busy ? "Saving…" : "Set New Price"}</button>
        </div>
      </div>
    </div>
  );
}
