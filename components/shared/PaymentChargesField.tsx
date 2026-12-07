"use client";
import { money } from "@/lib/format";
import { CHARGES_PLACEHOLDER, cashOutByCurrency, type ChargeCurrency } from "@/lib/paymentChargesMath";

// The ONE "Charges" control every payment form uses (2026-10-30): an optional bank / transaction fee paid ON TOP of the payment, defaulting to 0, in the
// payment's own currency (a choice only when the payment itself spans both). When a charge is entered it shows, BEFORE the user confirms, what will leave
// cash: payment + charges = total, per currency — and says the charge is booked as its own expense at approval. Presentation only: the amount is
// validated and recorded by the server (lib/paymentCharges.ts); nothing is converted here.
export default function PaymentChargesField({ charges, onCharges, currency, onCurrency, currencies, principal, branchPaid }: {
  charges: string; onCharges: (v: string) => void;
  currency: ChargeCurrency; onCurrency?: (c: ChargeCurrency) => void; currencies: ChargeCurrency[];
  principal: { cdf: number; usd: number };
  // The payment is made with a branch's own money: payment and charge both come from it, so the total is not company "cash out".
  branchPaid?: boolean;
}) {
  const value = Number(String(charges).replace(/[^0-9.]/g, "")) || 0;
  const out = cashOutByCurrency(principal, value, currency);
  return (
    <div className="fg" data-payment-charges>
      <label className="field-label" htmlFor="payment-charges">Charges (optional)</label>
      <div style={{ display: "flex", gap: 8, alignItems: "stretch" }}>
        <div className="cur-input" style={{ flex: 1, minWidth: 0 }}>
          <span className="pre">{currency === "USD" ? "$" : "FC"}</span>
          <input id="payment-charges" className="num" inputMode="decimal" value={charges} onChange={(e) => onCharges(e.target.value)} placeholder={CHARGES_PLACEHOLDER} />
        </div>
        {currencies.length > 1 && onCurrency
          ? <select className="field" aria-label="Charges currency" style={{ maxWidth: 96 }} value={currency} onChange={(e) => onCurrency(e.target.value as ChargeCurrency)}>{currencies.map((c) => <option key={c}>{c}</option>)}</select>
          : null}
      </div>
      <div className="t-sub" style={{ marginTop: 4 }}>Bank / transaction fee in {currencies.length > 1 ? "the chosen currency" : currency}. Recorded as a separate expense when the payment is approved.</div>
      {value > 0 && (
        <div className="review-block" style={{ margin: "8px 0 0" }} data-charges-review>
          <div className="review-line"><span className="rl">Charges</span><span className="rv num" style={{ fontWeight: 700 }}>{money(value, currency)}</span></div>
          {out.cdf > 0 && <div className="review-line"><span className="rl">{branchPaid ? "Total from branch money" : "Total cash out"} (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{money(out.cdf, "CDF")}</span></div>}
          {out.usd > 0 && <div className="review-line"><span className="rl">{branchPaid ? "Total from branch money" : "Total cash out"} (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>{money(out.usd, "USD")}</span></div>}
        </div>
      )}
    </div>
  );
}
