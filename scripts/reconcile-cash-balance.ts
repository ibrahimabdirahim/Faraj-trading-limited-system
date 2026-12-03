// READ-ONLY cash reconciliation (2026-09-22). Only SELECTs — never writes, in any mode.
//
// Compares, per currency:
//   RAW        cash re-derived here from the raw transaction rows inside the canonical cash window
//              (this script's own arithmetic — deliberately NOT through the app's ledger)
//   CANONICAL  getCashAtHand() — what the Dashboard (Available Cash, Financial Position), the
//              General Report and the Cash Report's "Cash at Hand" all show
//   LEDGER     the closing balance of getCashLedger over the same window (the Cash Report's rows)
//   PRE-FIX    the Dashboard formula used until 2026-09-22, reconstructed: it floored only Daily
//              Reports at the Opening Cash Balance date and had no upper bound at all
// and lists, with ids, every cash transaction that lies OUTSIDE the canonical window — those rows
// are exactly what made the old Dashboard and the Cash Report disagree.
//
// Usage:  npx tsx scripts/reconcile-cash-balance.ts
import { prisma } from "../lib/db";
import { getCashAtHand, getCashLedger, getOpeningCashBalance } from "../lib/metrics";
import { fmtDateInput } from "../lib/format";
import { isSupplierReceiveCash } from "../lib/accountSigns";

type Pair = { cdf: number; usd: number };
export type CashRow = { type: string; id: string; date: Date; ref: string; cdf: number; usd: number; note?: string }; // signed: + cash in, − cash out
const single = (currency: string, amount: number, sign: 1 | -1): Pair => ({ cdf: currency === "CDF" ? sign * amount : 0, usd: currency === "USD" ? sign * amount : 0 });

// Every row that can move company cash, with its signed effect — no date filter at all.
export async function loadAllCashRows(): Promise<CashRow[]> {
  const [reports, supplierPayments, branchPayments, companyExpenses, conversions, declarerPayments, customerPayments, transportPayments, driverPayments, cashGiven] = await Promise.all([
    prisma.dailyReport.findMany({ where: { status: "approved", deletedAt: null }, include: { branch: { select: { name: true } } } }),
    prisma.supplierPayment.findMany({ where: { status: "approved", affectsBranchBalance: false }, include: { supplier: { select: { name: true } } } }),
    prisma.branchPayment.findMany({ where: { status: "approved" }, include: { branch: { select: { name: true } }, dailyReport: { select: { status: true, deletedAt: true } } } }),
    prisma.companyExpense.findMany({ where: { status: "approved", affectsBranchBalance: false, paidByBranchId: null }, include: { category: { select: { name: true } } } }),
    prisma.currencyConversion.findMany({ where: { status: "approved", deletedAt: null } }),
    prisma.declarerPayment.findMany({ where: { status: "approved", affectsBranchBalance: false }, include: { declarer: { select: { name: true } } } }),
    prisma.customerPayment.findMany({ where: { status: "approved" }, include: { customer: { select: { name: true } } } }),
    prisma.transportPayment.findMany({ where: { status: "approved", affectsBranchBalance: false }, include: { transport: { select: { transporterName: true } } } }),
    prisma.driverPayment.findMany({ where: { status: "approved", affectsBranchBalance: false }, include: { driver: { select: { name: true } } } }),
    prisma.branchCashGiven.findMany({ where: { status: "approved" }, include: { branch: { select: { name: true } } } }),
  ]);
  const rows: CashRow[] = [];
  for (const r of reports) {
    // Branch Expenses (BranchExpense) are REPORTING ONLY (2026-09-22) — never subtracted from cash
    // here, exactly as getCashLedger no longer subtracts them. A report's cash effect is its cash.
    rows.push({ type: "Daily Report (cash)", id: r.id, date: r.date, ref: r.branch.name, cdf: r.cashCdf, usd: r.cashUsd });
  }
  for (const p of supplierPayments) {
    // CASH direction (not the account sign): a Receive Cash is cash IN, a Supplier Payment cash OUT.
    const cashIn = isSupplierReceiveCash(p.kind);
    rows.push({ type: cashIn ? "Supplier Receive Cash" : "Supplier Payment", id: p.id, date: p.date, ref: `${p.supplier.name}${p.referenceNumber ? ` · ${p.referenceNumber}` : ""}`, cdf: cashIn ? p.amountCdf : -p.amountCdf, usd: cashIn ? p.amountUsd : -p.amountUsd });
  }
  for (const p of branchPayments) {
    // A payment linked to an APPROVED Daily Report is already inside that report's cash — counted once, there.
    const coveredByReport = !!p.dailyReportId && p.dailyReport?.status === "approved";
    rows.push({ type: "Branch Payment", id: p.id, date: p.date, ref: p.branch.name, cdf: p.amountCdf, usd: p.amountUsd, note: coveredByReport ? "linked-to-approved-report" : undefined });
  }
  for (const e of companyExpenses) rows.push({ type: "Company Expense", id: e.id, date: e.date, ref: e.category.name, ...single(e.currency, e.amount, -1) });
  for (const c of conversions) rows.push({ type: `Currency Conversion ${c.type}`, id: c.id, date: c.date, ref: `${c.amount} -> ${c.convertedAmount}`, cdf: c.type === "USD_TO_CDF" ? c.convertedAmount : -c.amount, usd: c.type === "USD_TO_CDF" ? -c.amount : c.convertedAmount });
  for (const p of declarerPayments) rows.push({ type: "Declarer Payment", id: p.id, date: p.date, ref: p.declarer.name, cdf: -p.amountCdf, usd: -p.amountUsd });
  for (const p of customerPayments) rows.push({ type: "Customer Payment", id: p.id, date: p.date, ref: p.customer.name, cdf: p.amountCdf, usd: p.amountUsd });
  for (const p of transportPayments) rows.push({ type: "Transport Payment", id: p.id, date: p.date, ref: p.transport.transporterName || "Transport", ...single(p.currency, p.amount, -1) });
  for (const p of driverPayments) rows.push({ type: "Transport Payment", id: p.id, date: p.date, ref: p.driver.name, ...single(p.currency, p.amount, -1) });
  for (const g of cashGiven) rows.push({ type: "Give Cash", id: g.id, date: g.date, ref: g.branch.name, cdf: -g.amountCdf, usd: -g.amountUsd });
  return rows;
}

export type CashReconciliation = {
  window: { from: Date | null; to: Date }; opening: Pair & { effectiveDate: Date | null; counted: boolean };
  byType: Record<string, Pair & { rows: number }>; raw: Pair; canonical: Pair; ledger: Pair; preFix: Pair;
  outsideWindow: (CashRow & { why: string; inPreFixDashboard: boolean })[]; mismatches: string[];
};

export async function reconcileCash(): Promise<CashReconciliation> {
  const [canonical, openingRow, all] = await Promise.all([getCashAtHand(), getOpeningCashBalance(), loadAllCashRows()]);
  const { window } = canonical;
  const inWindow = (d: Date) => (!window.from || d >= window.from) && d < window.to;
  const openingCounted = !!openingRow && inWindow(openingRow.effectiveDate);
  const opening = { cdf: openingRow?.amountCdf ?? 0, usd: openingRow?.amountUsd ?? 0, effectiveDate: openingRow?.effectiveDate ?? null, counted: openingCounted };

  const byType: CashReconciliation["byType"] = {};
  const raw: Pair = { cdf: openingCounted ? opening.cdf : 0, usd: openingCounted ? opening.usd : 0 };
  const outsideWindow: CashReconciliation["outsideWindow"] = [];
  // The pre-fix Dashboard: the opening amount ALWAYS; Daily Reports on/after the opening date with
  // NO upper bound; every other type ALL-TIME.
  const preFix: Pair = { cdf: opening.cdf, usd: opening.usd };
  for (const r of all) {
    const covered = r.note === "linked-to-approved-report";
    const beforeOpening = !!window.from && r.date < window.from, future = r.date >= window.to;
    const isReport = r.type.startsWith("Daily Report");
    // pre-fix membership (mirrors the old getAvailableCash / getBranchPaymentsTotal exactly)
    const inPreFix = isReport ? !beforeOpening : r.type === "Branch Payment" ? (!covered || beforeOpening) : true;
    if (inPreFix) { preFix.cdf += r.cdf; preFix.usd += r.usd; }
    if (inWindow(r.date)) {
      if (covered) continue; // counted once, inside its Daily Report
      const t = (byType[r.type] ??= { cdf: 0, usd: 0, rows: 0 });
      t.cdf += r.cdf; t.usd += r.usd; t.rows += 1;
      raw.cdf += r.cdf; raw.usd += r.usd;
    } else if (r.cdf !== 0 || r.usd !== 0) {
      outsideWindow.push({ ...r, inPreFixDashboard: inPreFix, why: beforeOpening ? `dated before the Opening Cash Balance (${fmtDateInput(window.from!)}) — already inside that opening figure` : future ? "dated in the future — has not moved any cash yet" : "outside the window" });
    }
  }
  const ledgerRows = await getCashLedger({ from: window.from ?? undefined, to: window.to });
  const last = ledgerRows[ledgerRows.length - 1];
  const ledger: Pair = { cdf: last?.balanceCdf ?? 0, usd: last?.balanceUsd ?? 0 };
  const mismatches: string[] = [];
  const check = (label: string, a: Pair, b: Pair) => { if (Math.abs(a.cdf - b.cdf) > 0.005) mismatches.push(`${label}: CDF ${a.cdf} ≠ ${b.cdf}`); if (Math.abs(a.usd - b.usd) > 0.005) mismatches.push(`${label}: USD ${a.usd} ≠ ${b.usd}`); };
  check("RAW vs CANONICAL (Dashboard)", raw, canonical);
  check("RAW vs LEDGER (Cash Report)", raw, ledger);
  return { window, opening, byType, raw, canonical: { cdf: canonical.cdf, usd: canonical.usd }, ledger, preFix, outsideWindow, mismatches };
}

async function main() {
  console.log(`READ-ONLY cash reconciliation — database: ${(process.env.DATABASE_URL ?? "").replace(/:\/\/[^@]*@/, "://***@")}\n`);
  const r = await reconcileCash();
  const p = (x: Pair) => `CDF ${x.cdf.toLocaleString()} | USD ${x.usd.toLocaleString()}`;
  console.log(`Canonical cash window: from ${r.window.from ? fmtDateInput(r.window.from) : "(the beginning — no effective Opening Cash Balance)"} to before ${fmtDateInput(r.window.to)}`);
  console.log(`Opening Cash Balance: ${p(r.opening)} effective ${r.opening.effectiveDate ? fmtDateInput(r.opening.effectiveDate) : "—"} ${r.opening.counted ? "(counted)" : "(NOT counted — none, or not yet effective)"}\n`);
  console.log("Inside the window, by type (signed: + cash in, − cash out):");
  for (const [type, t] of Object.entries(r.byType).sort()) console.log(`  ${type.padEnd(38)} rows=${String(t.rows).padEnd(5)} ${p(t)}`);
  console.log(`\nRAW (this script's own arithmetic)      ${p(r.raw)}`);
  console.log(`CANONICAL getCashAtHand — Dashboard     ${p(r.canonical)}`);
  console.log(`LEDGER closing — Cash Report            ${p(r.ledger)}`);
  console.log(`PRE-FIX Dashboard formula (reconstructed) ${p(r.preFix)}`);
  console.log(`  pre-fix − canonical = CDF ${(r.preFix.cdf - r.canonical.cdf).toLocaleString()} | USD ${(r.preFix.usd - r.canonical.usd).toLocaleString()}   <- the old Dashboard-vs-Report gap`);
  console.log(`\nTransactions OUTSIDE the canonical window (${r.outsideWindow.length}) — the rows behind that gap:`);
  for (const o of r.outsideWindow.sort((a, b) => a.date.getTime() - b.date.getTime())) {
    console.log(`  ${fmtDateInput(o.date)} ${o.type.padEnd(34)} id=${o.id} ${o.ref} | effect CDF ${o.cdf.toLocaleString()} / USD ${o.usd.toLocaleString()} | counted by the old Dashboard: ${o.inPreFixDashboard ? "YES" : "no"} | ${o.why}`);
  }
  const gap = r.outsideWindow.filter((o) => o.inPreFixDashboard).reduce((a, o) => ({ cdf: a.cdf + o.cdf, usd: a.usd + o.usd }), { cdf: 0, usd: 0 });
  console.log(`  sum of the rows the old Dashboard counted: CDF ${gap.cdf.toLocaleString()} | USD ${gap.usd.toLocaleString()}`);
  console.log(r.mismatches.length ? `\n✖ MISMATCH:\n  ${r.mismatches.join("\n  ")}` : "\n✔ RAW = Dashboard = Cash Report, in both currencies.");
  process.exitCode = r.mismatches.length ? 1 : 0;
}

if (require.main === module) {
  main().finally(() => prisma.$disconnect());
}
