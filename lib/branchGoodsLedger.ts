// The Branch account pop-up's "Transaction history" running balance — moved here VERBATIM from
// components/branches/accounts/BranchGoodsDetailModal.tsx (2026-09-21). It is pure (no React, no
// server action), so the pop-up and scripts/reconcile-account-balances.ts both import this ONE
// function; the component file itself imports app/actions.ts, which a plain Node process cannot load.
import { fmt, branchDispatchNumber, branchPaymentNumber, branchCashGivenNumber, branchGoodsSettlementNumber, companyExpenseNumber } from "./format";
import type { BranchGoodsDetail } from "./metrics";
import { applyCurrencySettlementDirection, goodsSettlementNativeAmounts, type SettlementDirection } from "./currencySettlementMath";
import { branchPaymentAccountSign, branchGoodsDispatchAccountSign, branchGiveCashAccountSign, branchGoodsSettlementAccountSign, branchExpenseAccountSign } from "./accountSigns";

// date is a "YYYY-MM-DD" string throughout — see BranchGoodsDetail's own comment in
// lib/metrics.ts for why (never a Date object crossing into this client component).
export type Txn = { date: string; type: string; reference: string; description: string; amount: number; status: string };

// Merges approved dispatches (+), Give Cash (+), approved branch expenses (+), approved payments
// (−) and approved goods settlements (−) into one running-balance ledger, CDF and USD kept as separate running totals.
// POSITIVE = the branch owes Faraj; every sign comes from lib/accountSigns.ts, the same source
// foldBranchGoodsBalance uses, so this running balance always lands on the exact same final number
// as detail.balanceCdf/balanceUsd (the "Outstanding balance" shown above it in the same modal).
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
    // Goods Dispatched INCREASES what the branch owes — same sign and the SAME "both" conversion
    // as foldBranchGoodsBalance: a dispatch priced in the other currency still counts here,
    // converted at this dispatch's OWN stored rate (never today's rate). With no stored rate it has
    // no value in this currency — in the fold as well — so it is skipped.
    const applied = applyCurrencySettlementDirection(d.currency === "CDF" ? d.totalValue : 0, d.currency === "USD" ? d.totalValue : 0, "both", d.exchangeRate);
    const amt = currency === "CDF" ? applied.cdf : applied.usd;
    if (!amt) continue;
    const products = `${d.lines.length} product${d.lines.length === 1 ? "" : "s"}`;
    const description = d.currency === currency ? products : `${products} · ${d.currency === "USD" ? "$" : ""}${fmt(d.totalValue)}${d.currency === "CDF" ? " CDF" : ""} @ ${fmt(d.exchangeRate ?? 0)}`;
    txns.push({ date: d.date, type: "Goods Dispatched", reference: branchDispatchNumber(d.seq), description, amount: branchGoodsDispatchAccountSign() * amt, status: d.status });
  }
  for (const g of detail.cashGiven) {
    if (g.status !== "approved" || !counted(g.date)) continue;
    // Give Cash — Faraj handed cash TO the branch, so the branch owes MORE, the same direction as
    // Goods Dispatched and the same "both" conversion foldBranchGoodsBalance applies.
    const applied = applyCurrencySettlementDirection(g.amountCdf, g.amountUsd, "both", g.exchangeRate);
    const amt = currency === "CDF" ? applied.cdf : applied.usd;
    if (!amt) continue;
    txns.push({ date: g.date, type: "Give Cash", reference: branchCashGivenNumber(g.seq), description: g.method, amount: branchGiveCashAccountSign() * amt, status: "—" });
  }
  for (const e of detail.expenses) {
    if (e.status !== "approved" || !counted(e.date)) continue;
    // Expense Faraj paid on the branch's behalf (2026-09-27) — the branch owes MORE, same direction
    // as Give Cash; one amount in one currency, converted into the other at ITS OWN stored rate,
    // exactly as foldBranchGoodsBalance's `expenses` term does. Only rows the fold counts
    // (affectsBranchBalance) are in detail.expenses at all.
    const applied = applyCurrencySettlementDirection(e.currency === "CDF" ? e.amount : 0, e.currency === "USD" ? e.amount : 0, "both", e.exchangeRate);
    const amt = currency === "CDF" ? applied.cdf : applied.usd;
    if (!amt) continue;
    const description = e.currency === currency ? e.categoryName : `${e.categoryName} · ${e.currency === "USD" ? "$" : ""}${fmt(e.amount)}${e.currency === "CDF" ? " CDF" : ""} @ ${fmt(e.exchangeRate ?? 0)}`;
    txns.push({ date: e.date, type: "Expense", reference: companyExpenseNumber(e.seq), description, amount: branchExpenseAccountSign() * amt, status: e.status });
  }
  for (const p of detail.payments) {
    if (p.status !== "approved" || !counted(p.date)) continue;
    // A Branch Payment REDUCES what the branch owes. Same conversion the server fold uses, and the
    // sign comes from the same branchPaymentAccountSign helper, so only a historical row that
    // stores "us_to_branch" ever increases it.
    const applied = applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, p.settlementDirection as SettlementDirection, p.exchangeRate);
    const sign = branchPaymentAccountSign(p.flowDirection);
    const amt = sign * (currency === "CDF" ? applied.cdf : applied.usd);
    if (!amt) continue;
    txns.push({ date: p.date, type: "Payment", reference: branchPaymentNumber(p.seq), description: p.method, amount: amt, status: p.status });
  }
  // Supplier / Declarer payments attributed to this branch (2026-11-28) — REDUCE what is owed, at their own stored rate, the same "both" conversion the fold applies.
  for (const p of detail.attributedPayments ?? []) {
    if (p.status !== "approved" || !counted(p.date)) continue;
    const applied = applyCurrencySettlementDirection(p.amountCdf, p.amountUsd, "both", p.exchangeRate);
    const amt = branchPaymentAccountSign("branch_to_us") * (currency === "CDF" ? applied.cdf : applied.usd);
    if (!amt) continue;
    txns.push({ date: p.date, type: "Payment", reference: p.reference, description: p.description, amount: amt, status: p.status });
  }
  for (const s of detail.settlements) {
    if (s.status !== "approved" || !counted(s.date)) continue;
    // Goods Settlement — a branch settling what it owes with physical goods instead of cash.
    // REDUCES what is owed, the same direction as a Branch Payment (branchGoodsSettlementAccountSign).
    const nativeAmounts = goodsSettlementNativeAmounts(s);
    const applied = applyCurrencySettlementDirection(nativeAmounts.amountCdf, nativeAmounts.amountUsd, "both", s.exchangeRate);
    const amt = currency === "CDF" ? applied.cdf : applied.usd;
    if (!amt) continue;
    txns.push({ date: s.date, type: "Goods Settlement", reference: branchGoodsSettlementNumber(s.seq), description: "Goods returned", amount: branchGoodsSettlementAccountSign() * amt, status: s.status });
  }
  // Plain string comparison — never round-tripped through Date (see the Txn type's own comment).
  txns.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  let running = 0;
  return txns.map((t) => { running += t.amount; return { ...t, balanceAfter: running }; });
}
