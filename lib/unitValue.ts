import { convertOneWay } from "./currencySettlementMath";
import { unitMoney } from "./format";

// The other-currency representation of a per-unit monetary value — DISPLAY ONLY. The source amount
// and its currency are never altered or stored differently; this just reads the same value back in
// the other currency through convertOneWay (the one canonical conversion every other dual-currency
// display already uses) at the rate that applies to THAT transaction/form. No rate, or nothing to
// convert -> null, never a guessed figure.
export function unitValueEquivalent(amount: number, currency: "CDF" | "USD", rate: number | null | undefined): { amount: number; currency: "CDF" | "USD" } | null {
  const converted = convertOneWay(amount, currency, rate && rate > 0 ? rate : null);
  return converted == null ? null : { amount: converted, currency: currency === "CDF" ? "USD" : "CDF" };
}

// "≈ $0.67" / "≈ 14,250 FC" — formatted with unitMoney, the app's existing per-unit formatter.
export function formatUnitValueEquivalent(amount: number, currency: "CDF" | "USD", rate: number | null | undefined): string | null {
  const eq = unitValueEquivalent(amount, currency, rate);
  return eq ? `≈ ${unitMoney(eq.amount, eq.currency)}` : null;
}
