// The Branch account pop-up's "Transaction history" running balance — moved here VERBATIM from
// components/branches/accounts/BranchGoodsDetailModal.tsx (2026-09-21). It is pure (no React, no
// server action), so the pop-up and scripts/reconcile-account-balances.ts both import this ONE
// function; the component file itself imports app/actions.ts, which a plain Node process cannot load.
import { fmt, branchDispatchNumber, branchPaymentNumber, branchCashGivenNumber, branchGoodsSettlementNumber } from "./format";
import type { BranchGoodsDetail } from "./metrics";
import { applyCurrencySettlementDirection, goodsSettlementNativeAmounts, type SettlementDirection } from "./currencySettlementMath";
import { branchPaymentAccountSign } from "./accountSigns";

// date is a "YYYY-MM-DD" string throughout — see BranchGoodsDetail's own comment in
// lib/metrics.ts for why (never a Date object crossing into this client component).
export type Txn = { date: string; type: string; reference: string; description: string; amount: number; status: string };

// Merges approved dispatches (always −), Give Cash (always −), approved payments (+ — see that
// loop's own comment) and approved goods settlements (always +) into one running-balance ledger, CDF and USD kept as
// separate running totals — exactly the "Transaction History" shape
// the spec describes (Date/Type/Reference/Change/Balance After), built from the same canonical
// figures getBranchGoodsDetail already returns, never re-derived independently. Negative = owed
// (see foldBranchGoodsBalance in lib/metrics.ts) — this running balance must always land on the
// exact same final number as detail.balanceCdf/balanceUsd (the "Outstanding balance" shown above
// it in this same modal), since both trace back to the identical canonical fold.
export function buildLedger(detail: BranchGoodsDetail, currency: "CDF" | "USD") {
  const txns: Txn[] = [];
  if (currency === "CDF" ? detail.openingCdf !== 0 : detail.openingUsd !== 0) {
    // "1970-01-01" sentinel (matches the previous new Date(0) behavior) only when no effective
    // date was ever recorded — sorts first, same as before, and is still a valid displayable date.
    txns.push({ date: detail.openingEffectiveDate ?? "1970-01-01", type: "Opening Balance", reference: "—", description: "Carried forward", amount: currency === "CDF" ? detail.openingCdf : detail.openingUsd, status: "—" });
  }
  // foldBranchGoodsBalance ignores everything dated before the opening balance's effective date
  // (the opening already carries it), so this history must too or the two would disagree.
  const counted = (date: string) => !detail.openingEffectiveDate || date >= detail.openingEffectiveDate;
  for (const d of detail.dispatches) {
    if (d.status !== "approved" || !counted(d.date)) continue;
    // A charge against the branch — negative = owed, so this SUBTRACTS, same direction and the
    // SAME "both" conversion as foldBranchGoodsBalance: a dispatch priced in the other currency
    // still counts here, converted at this dispatch's OWN stored rate (never today's rate). With
    // no stored rate it has no value in this currency — in the fold as well — so it is skipped.
    const applied = applyCurrencySettlementDirection(d.currency === "CDF" ? d.totalValue : 0, d.currency === "USD" ? d.totalValue : 0, "both", d.exchangeRate);
    const amt = currency === "CDF" ? applied.cdf : applied.usd;
    if (!amt) continue;
    const products = `${d.lines.length} product${d.lines.length === 1 ? "" : "s"}`;
    const description = d.currency === currency ? products : `${products} · ${d.currency === "USD" ? "$" : ""}${fmt(d.totalValue)}${d.currency === "CDF" ? " CDF" : ""} @ ${fmt(d.exchangeRate ?? 0)}`;
    txns.push({ date: d.date, type: "Goods Dispatched", reference: branchDispatchNumber(d.seq), description, amount: -amt, status: d.status });
  }
  for (const g of detail.cashGiven) {
    if (!counted(g.date)) continue;
    // Give Cash — Faraj handed cash TO the branch, so it SUBTRACTS (the branch owes more), the same
    // direction as Goods Dispatched and the same "both" conversion foldBranchGoodsBalance applies.
    const applied = applyCurrencySettlementDirection(g.amountCdf, g.amountUsd, "both", g.exchangeRate);
    const amt = currency === "CDF" ? applied.cdf : applied.usd;
    if (!amt) continue;
    txns.push({ date: g.date, type: "Give Cash", reference: branchCashGivenNumber(g.seq), description: g.method, amount: -amt, status: "—" });
  }
  for (const p of detail.payments) {
    if (p.status !== "approved" || !counted(p.date)) continue;
    // A Branch Payment is POSITIVE — it reduces what the branch owes. Same conversion the server
    // fold uses, and the sign comes from the same branchPaymentAccountSign helper, so only a
    // historical row that stores "us_to_branch" is ever negative.
    const applied = applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, p.settlementDirection as SettlementDirection, p.exchangeRate);
    const sign = branchPaymentAccountSign(p.flowDirection);
    const amt = sign * (currency === "CDF" ? applied.cdf : applied.usd);
    if (!amt) continue;
    txns.push({ date: p.date, type: "Payment", reference: branchPaymentNumber(p.seq), description: p.method, amount: amt, status: p.status });
  }
  for (const s of detail.settlements) {
    if (s.status !== "approved" || !counted(s.date)) continue;
    // Goods Settlement (2026-09-14, direction corrected 2026-09-19) — a branch settling what it
    // owes with physical goods instead of cash. Always ADDS, the SAME direction as a
    // "branch_to_us" Payment — see foldBranchGoodsBalance's own settledCdf/settledUsd comment
    // (lib/metrics.ts), never a second formula. This loop previously SUBTRACTED, a stale leftover
    // of the superseded pre-2026-09-18 rule that was fixed everywhere else (foldBranchGoodsBalance,
    // buildBranchStatement, getBranchGoodsSettlementBalanceContext) but missed here, which made
    // this modal's own "Transaction history" running balance silently disagree with the
    // "Outstanding balance" figure shown right above it in the SAME modal.
    const nativeAmounts = goodsSettlementNativeAmounts(s);
    const applied = applyCurrencySettlementDirection(nativeAmounts.amountCdf, nativeAmounts.amountUsd, "both", s.exchangeRate);
    const amt = currency === "CDF" ? applied.cdf : applied.usd;
    if (!amt) continue;
    txns.push({ date: s.date, type: "Goods Settlement", reference: branchGoodsSettlementNumber(s.seq), description: "Goods returned", amount: amt, status: s.status });
  }
  // Plain string comparison — never round-tripped through Date (see the Txn type's own comment).
  txns.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  let running = 0;
  return txns.map((t) => { running += t.amount; return { ...t, balanceAfter: running }; });
}
