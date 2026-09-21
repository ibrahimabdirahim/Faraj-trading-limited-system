import { formatUnitValueEquivalent } from "@/lib/unitValue";

// The second line under any per-unit monetary value: the same value in the other currency
// (see lib/unitValue.ts). Renders nothing when there is no applicable rate or no value yet, so a
// screen never shows an invented figure. One component, so every Unit Value looks the same.
export default function UnitValueEquivalent({ amount, currency, rate }: { amount: number; currency: "CDF" | "USD"; rate: number | null | undefined }) {
  const text = formatUnitValueEquivalent(amount, currency, rate);
  if (!text) return null;
  return <div className="t-sub num" style={{ fontSize: 11.5, marginTop: 2, textAlign: "right", whiteSpace: "nowrap" }} title="Same value in the other currency, at this transaction's exchange rate — display only">{text}</div>;
}
