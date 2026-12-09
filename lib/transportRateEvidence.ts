// What the Finance rate history can show about a transport / driver payment that was saved WITHOUT its own rate.
// The one rule behind the read-only audit, the investigation script and the approved correction, so they can never disagree.
//
//   CANDIDATE — recorded on its own payment date, a Finance rate was in effect when it was recorded, and Finance did not change the rate that day.
//   REVIEW    — back-dated, or the rate changed that day: more than one rate is arguable, so a person must choose and document it.
//   NONE      — no Finance rate existed when it was recorded.
// Nothing here is a fact about the payment: no rate was ever stored on it. It is evidence for an approval, never an automatic value.
import { fmtDateInput } from "./format";
import { businessDateOfInstant } from "./timezone";

export type RateRow = { rate: number; effectiveAt: Date; createdAt: Date };
export type RateEvidence = { finding: "CANDIDATE" | "REVIEW" | "NONE"; rate: number | null; inEffect: RateRow | null; why: string; paymentDay: string; recordedDay: string };

export function rateEvidence(payment: { date: Date; createdAt: Date }, rates: RateRow[], tz: string): RateEvidence {
  const paymentDay = fmtDateInput(payment.date), recordedDay = businessDateOfInstant(payment.createdAt, tz);
  const inEffect = rates.filter((r) => r.effectiveAt <= payment.createdAt && r.createdAt <= payment.createdAt).at(-1) ?? null;
  const changedThatDay = rates.some((r) => businessDateOfInstant(r.effectiveAt, tz) === paymentDay);
  const finding = !inEffect ? "NONE" : recordedDay === paymentDay && !changedThatDay ? "CANDIDATE" : "REVIEW";
  const why = !inEffect ? "no Finance rate existed yet" : recordedDay !== paymentDay ? `recorded ${recordedDay}, not on its date` : changedThatDay ? "the Finance rate changed that day" : "recorded on its date, one rate in effect";
  return { finding, rate: finding === "CANDIDATE" ? inEffect!.rate : null, inEffect, why, paymentDay, recordedDay };
}

// The other-currency amount a branch account would gain once the payment has a rate: CDF payment → USD (÷ rate), USD payment → CDF (× rate).
export function otherCurrencyEquivalent(amount: number, currency: string, rate: number): { currency: "USD" | "CDF"; amount: number } {
  return currency === "USD" ? { currency: "CDF", amount: Math.round(amount * rate) } : { currency: "USD", amount: Math.round((amount / rate) * 100) / 100 };
}
