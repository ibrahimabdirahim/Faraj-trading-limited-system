"use client";
import { useEffect, useRef, useState } from "react";
import { getCurrentExchangeRateForForm } from "@/app/actions";
import { fmt, money } from "@/lib/format";
import { validRate } from "@/lib/reportingConversion";
import { transportPaymentEquivalent } from "@/lib/transportRate";
import { isNextRedirectError } from "@/lib/nextRedirect";

// The one exchange-rate field of every Transport / driver payment form: prefilled from Finance → Exchange Rate, shown with what will be saved.
// A saved payment keeps ITS OWN rate — `prefill` is false when editing, so Finance's current rate is only shown for reference, never filled in.
export default function TransportRateField({ value, onChange, prefill, amount, currency }: { value: string; onChange: (v: string) => void; prefill: boolean; amount: number; currency: "CDF" | "USD" }) {
  const [finance, setFinance] = useState<number | null | undefined>(undefined);
  const typed = useRef(value); // what is in the field when Finance answers: a rate already typed is never overwritten
  useEffect(() => { typed.current = value; }, [value]);
  useEffect(() => {
    let cancelled = false;
    getCurrentExchangeRateForForm()
      .then((r) => {
        if (cancelled) return;
        setFinance(r.currentRate);
        if (prefill && !typed.current && r.currentRate) onChange(String(r.currentRate));
      })
      .catch((err) => { if (isNextRedirectError(err)) throw err; if (!cancelled) setFinance(null); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const rate = validRate(value);
  const eq = transportPaymentEquivalent({ amount, currency, exchangeRate: rate });
  const differs = !!rate && !!finance && rate !== finance;
  return (
    <div className="fg" style={{ marginBottom: 10 }}>
      <label className="field-label">Exchange rate (FC per $1)</label>
      <div className="cur-input" style={{ maxWidth: 220 }}><span className="pre">FC/$</span><input className="num" inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} placeholder="e.g. 2300" aria-label="Exchange rate (FC per $1)" data-testid="transport-rate" /></div>
      <div className="t-sub" style={{ fontSize: 12, marginTop: 4 }} data-testid="transport-rate-note">
        {finance === undefined ? "Loading the Finance rate…" : finance ? `Finance rate now: ${fmt(finance, 2)}.` : "No rate is set in Finance → Exchange Rate."}
        {differs && " This payment will use the rate entered above, not the Finance rate."}
        {!prefill && !value && " This payment has no saved rate. Enter one only if you know the rate that applied."}
        {rate && amount > 0 ? (currency === "USD" ? ` Equivalent: ${money(eq.cdf!, "CDF")}.` : ` Equivalent: ${money(eq.usd!, "USD")}.`) : ""}
      </div>
    </div>
  );
}
