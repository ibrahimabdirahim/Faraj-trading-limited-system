// THE authoritative Driver Outstanding aggregation (2026-11-19 owner decision). Pure and client-safe (types only from ./transport).
//
// Per driver and currency the balance is ALREADY computed by the existing pipeline (foldTransportByDriver + applyDriverOpeningBalance + foldDriverOtherPayments — the Transport → Drivers List):
//     Net Driver Outstanding = driver's opening balance + approved Transport obligations − approved Transport payments − ALL approved "Other" driver payments
//     positive = Faraj owes the driver · zero = settled · NEGATIVE = the driver is overpaid (a credit for Faraj) — never clamped to 0, never absolute-valued.
// This module only SUMS those signed balances. Every location that shows a consolidated Transport Outstanding — Suppliers → Transport report, Drivers List, Dashboard, Faraj General Report — reads it through here
// (directly, or through lib/drivers.ts getTransportPayablePosition, which is built on it), so no second formula exists.
//   GROSS obligations / GROSS approved payments / NET outstanding are kept apart: net = openings + obligations − payments − other payments, and a test asserts the identity.
// Approved obligations with NO driver and the company-wide Transport Opening Balance are NOT part of this total (current owner rule); they are reported separately elsewhere.
import type { DriverBalanceTotals } from "./transport";

export type DriverBalanceLike = Pick<DriverBalanceTotals, "driverId" | "currency" | "transportCost" | "paid" | "openingBalance" | "otherApplied" | "otherBeyondOwed" | "outstanding">;
export type DriverOutstandingCurrencyTotals = {
  currency: "CDF" | "USD";
  grossObligations: number;       // Σ approved driver-linked Transport obligations
  openings: number;               // Σ drivers' own opening balances
  grossApprovedPayments: number;  // Σ approved Transport payments on those obligations
  otherPayments: number;          // Σ approved "Other" driver payments (applied + beyond-owed — each counted ONCE, in full)
  net: number;                    // Σ signed driver balances (= openings + grossObligations − grossApprovedPayments − otherPayments)
  owedTotal: number;              // Σ of the positive balances (Faraj owes these drivers)
  creditTotal: number;            // Σ of the negative balances (SIGNED, ≤ 0): overpaid drivers = Faraj credit
  drivers: number; driversOwed: number; driversInCredit: number; driversSettled: number;
};
export type DriverOutstandingTotals = Record<"CDF" | "USD", DriverOutstandingCurrencyTotals>;

const blank = (currency: "CDF" | "USD"): DriverOutstandingCurrencyTotals => ({ currency, grossObligations: 0, openings: 0, grossApprovedPayments: 0, otherPayments: 0, net: 0, owedTotal: 0, creditTotal: 0, drivers: 0, driversOwed: 0, driversInCredit: 0, driversSettled: 0 });

export function aggregateDriverOutstanding(balances: DriverBalanceLike[]): DriverOutstandingTotals {
  const out: DriverOutstandingTotals = { CDF: blank("CDF"), USD: blank("USD") };
  for (const b of balances) {
    const t = out[b.currency === "USD" ? "USD" : "CDF"];
    t.grossObligations += b.transportCost; t.openings += b.openingBalance; t.grossApprovedPayments += b.paid; t.otherPayments += b.otherApplied + b.otherBeyondOwed;
    t.net += b.outstanding; t.drivers++;
    if (b.outstanding > 0) { t.owedTotal += b.outstanding; t.driversOwed++; } else if (b.outstanding < 0) { t.creditTotal += b.outstanding; t.driversInCredit++; } else t.driversSettled++;
  }
  for (const t of [out.CDF, out.USD]) for (const k of ["grossObligations", "openings", "grossApprovedPayments", "otherPayments", "net", "owedTotal", "creditTotal"] as const) t[k] = t[k] + 0; // no "-0"
  return out;
}

export type OutstandingState = "owed" | "credit" | "settled";
export const outstandingState = (net: number): OutstandingState => (net > 0 ? "owed" : net < 0 ? "credit" : "settled");
// Plain-language label for a SIGNED driver / consolidated balance (drivers' perspective: positive = Faraj owes).
export const OUTSTANDING_LABEL: Record<OutstandingState, string> = {
  owed: "Faraj owes the driver",
  credit: "Driver credit — Faraj has a credit",
  settled: "Settled",
};
export const outstandingLabel = (net: number): string => OUTSTANDING_LABEL[outstandingState(net)];
