// Account-balance convention migration — PHASE 1: DRY RUN ONLY (2026-09-21).
//
// Final business formulas (one convention for old and new data alike):
//   Supplier = Opening − Purchases + Supplier Payments − Cash Received + Goods Settlements
//   Branch   = Opening + Goods Dispatched + Cash Given − Branch Payments − Goods Settlements
//   Customer = Opening + Sales − Customer Payments
//
// What is physically stored, and therefore what CAN need migrating:
//   • Transaction rows store AMOUNTS (always ≥ 0), never a signed account effect. Their effect is
//     decided by the transaction TYPE through lib/accountSigns.ts at read time, so every existing
//     row already participates in the new formulas — nothing to rewrite, nothing starts from zero.
//   • TWO kinds of stored value DO carry a legacy direction:
//       1. CustomerOpeningBalance / BranchGoodsOpeningBalance amounts — written as "−X = owes X".
//          Target state: DATABASE OPENING = BUSINESS OPENING (+X = owes Faraj), after which the
//          read-time translation (storedOpeningBalanceSign) is removed for good.
//       2. BranchPayment.flowDirection — rows mechanically written "us_to_branch" make a payment
//          INCREASE what the branch owes (plan: scripts/fix-branch-payment-flow-direction.ts).
//   • SavedStatement / GeneratedReport hold locked JSON documents; they are inventoried here and
//     are never rewritten by any mode of this script.
//
// This file only ever SELECTs. `--apply` is REFUSED in this phase: the apply step needs a
// reviewed dry run, a confirmed database backup, and the per-row convention marker described in
// the report's migration strategy (so a row can never be converted twice).
//
// Usage:  npx tsx scripts/migrate-account-balance-convention.ts            (dry run — the default)
//         npx tsx scripts/migrate-account-balance-convention.ts --dry-run  (same)
import { prisma } from "../lib/db";
import { getSuppliersWithBalances, getBranchesWithGoodsBalances, foldBranchGoodsBalance } from "../lib/metrics";
import { getCustomersWithBalances } from "../lib/customers";
import { storedOpeningBalanceSign } from "../lib/accountSigns";
import { fmtDateInput } from "../lib/format";
import { planRepair, ERA_B_START } from "./fix-branch-payment-flow-direction";
import { reconcileSuppliers, reconcileBranches, reconcileCustomers } from "./reconcile-account-balances";

// The Branch opening-balance form got its explicit "Branch owes us / We owe branch" toggle in
// commit 7743f5c (2026-09-12T21:30:30Z — the same commit as ERA_B_START). A row last saved on or
// after that was entered through the toggle, so its stored sign is an explicit, reliable choice.
// Before it the amount's sign was typed by hand, and until 2026-08-29 the on-screen text told
// users the OPPOSITE rule ("type a minus sign if this branch started with a credit").
const BRANCH_TOGGLE_SINCE = ERA_B_START;

export type OpeningPlanRow = {
  accountType: "Branch" | "Customer"; accountId: string; account: string; rowId: string;
  storedCdf: number; storedUsd: number; currentMeaning: string; newCdf: number; newUsd: number;
  action: "convert" | "none (zero)"; confidence: "reliable" | "MANUAL REVIEW"; reason: string;
  effectiveDate: string; updatedAt: string;
};

const flip = (n: number) => storedOpeningBalanceSign() * n || 0;
const meaning = (cdf: number, usd: number, who: string) => {
  const s = cdf || usd;
  return s === 0 ? "no opening amount" : s < 0 ? `${who} owes Faraj` : `Faraj owes ${who} (credit)`;
};

export async function planOpeningBalances(): Promise<OpeningPlanRow[]> {
  const [branchRows, customerRows] = await Promise.all([
    prisma.branchGoodsOpeningBalance.findMany({ include: { branch: { select: { name: true } } }, orderBy: { createdAt: "asc" } }),
    prisma.customerOpeningBalance.findMany({ include: { customer: { select: { name: true } } }, orderBy: { createdAt: "asc" } }),
  ]);
  const out: OpeningPlanRow[] = [];
  const base = (r: { id: string; amountCdf: number; amountUsd: number; effectiveDate: Date; updatedAt: Date }) => ({
    rowId: r.id, storedCdf: r.amountCdf, storedUsd: r.amountUsd, newCdf: flip(r.amountCdf), newUsd: flip(r.amountUsd),
    effectiveDate: fmtDateInput(r.effectiveDate), updatedAt: r.updatedAt.toISOString(),
  });
  for (const r of branchRows) {
    const zero = r.amountCdf === 0 && r.amountUsd === 0, sample = r.amountCdf || r.amountUsd, viaToggle = r.updatedAt >= BRANCH_TOGGLE_SINCE;
    const mixed = r.amountCdf * r.amountUsd < 0;
    const reliable = zero || (!mixed && (sample < 0 || viaToggle));
    out.push({
      accountType: "Branch", accountId: r.branchId, account: r.branch.name, ...base(r),
      currentMeaning: meaning(r.amountCdf, r.amountUsd, "branch"), action: zero ? "none (zero)" : "convert", confidence: reliable ? "reliable" : "MANUAL REVIEW",
      reason: zero ? "0 is 0 in both conventions"
        : mixed ? "CDF and USD carry opposite signs — confirm each with the branch before converting"
        : sample < 0 ? "stored −X was always 'branch owes X' (typed '−' or the 'Branch owes us' toggle) → +X under positive = owes Faraj"
        : viaToggle ? "stored +X saved through the explicit 'We owe branch' toggle → −X (Faraj owes the branch)"
        : "stored +X typed by hand BEFORE the toggle existed (and possibly under on-screen text that said '+ = owed') — it may really be a DEBT; confirm with the business before converting",
    });
  }
  for (const r of customerRows) {
    const zero = r.amountCdf === 0 && r.amountUsd === 0, sample = r.amountCdf || r.amountUsd, mixed = r.amountCdf * r.amountUsd < 0;
    const reliable = zero || (!mixed && sample < 0);
    out.push({
      accountType: "Customer", accountId: r.customerId, account: r.customer.name, ...base(r),
      currentMeaning: meaning(r.amountCdf, r.amountUsd, "customer"), action: zero ? "none (zero)" : "convert", confidence: reliable ? "reliable" : "MANUAL REVIEW",
      reason: zero ? "0 is 0 in both conventions"
        : mixed ? "CDF and USD carry opposite signs — confirm each with the customer before converting"
        : sample < 0 ? "stored −X: nobody types '−' by accident — 'customer owes X' → +X under positive = owes Faraj"
        : "stored +X: the Customer form never said which sign meant 'owes', so a debt may have been typed as a plain positive number — confirm whether this is a real CREDIT before converting",
    });
  }
  return out;
}

// Locked JSON documents. Inventory only — classified, never rewritten.
export async function snapshotInventory() {
  const [statements, reports] = await Promise.all([
    prisma.savedStatement.findMany({ select: { id: true, kind: true, entityName: true, periodLabel: true, generatedAt: true, deletedAt: true }, orderBy: { generatedAt: "asc" } }),
    prisma.generatedReport.findMany({ select: { id: true, slug: true, documentNo: true, filterLabel: true, generatedAt: true, deletedAt: true }, orderBy: { generatedAt: "asc" } }),
  ]);
  // Report slugs whose locked figures include a Branch/Customer balance (their convention changes)
  // or a Supplier Receive Cash sign; every other slug is unaffected by this migration.
  const AFFECTED_REPORT_SLUGS = new Set(["branch-settlement", "customer-balance", "general", "payment"]);
  return {
    savedStatements: statements.map((s) => ({ ...s, generatedAt: s.generatedAt.toISOString(), deleted: !!s.deletedAt, affected: s.kind === "branch" })),
    generatedReports: reports.map((r) => ({ ...r, generatedAt: r.generatedAt.toISOString(), deleted: !!r.deletedAt, affected: AFFECTED_REPORT_SLUGS.has(r.slug) })),
  };
}

// Counts + sanity checks over every transaction table: a NEGATIVE stored amount would silently
// invert that row's effect under any formula, so it is surfaced rather than assumed absent.
export async function transactionInventory() {
  const neg = { lt: 0 };
  const [purchases, purchasesNeg, sPay, sPayNeg, sKinds, sSettle, sSettleNeg, dispatches, dispatchesNeg, bPay, bPayNeg, bFlow, cashGiven, cashGivenNeg, bSettle, bSettleNeg, sales, salesNeg, cPay, cPayNeg] = await Promise.all([
    prisma.supplierPurchase.count(), prisma.supplierPurchase.count({ where: { totalAmount: neg } }),
    prisma.supplierPayment.count(), prisma.supplierPayment.count({ where: { OR: [{ amountCdf: neg }, { amountUsd: neg }] } }),
    prisma.supplierPayment.groupBy({ by: ["kind"], _count: true }),
    prisma.supplierGoodsSettlement.count(), prisma.supplierGoodsSettlement.count({ where: { OR: [{ amountCdf: neg }, { amountUsd: neg }, { totalValue: neg }] } }),
    prisma.branchGoodsDispatch.count(), prisma.branchGoodsDispatch.count({ where: { totalValue: neg } }),
    prisma.branchPayment.count(), prisma.branchPayment.count({ where: { OR: [{ amountCdf: neg }, { amountUsd: neg }] } }),
    prisma.branchPayment.groupBy({ by: ["flowDirection"], _count: true }),
    prisma.branchCashGiven.count(), prisma.branchCashGiven.count({ where: { OR: [{ amountCdf: neg }, { amountUsd: neg }] } }),
    prisma.branchGoodsSettlement.count(), prisma.branchGoodsSettlement.count({ where: { OR: [{ amountCdf: neg }, { amountUsd: neg }, { totalValue: neg }] } }),
    prisma.customerSale.count(), prisma.customerSale.count({ where: { OR: [{ amountCdf: neg }, { amountUsd: neg }] } }),
    prisma.customerPayment.count(), prisma.customerPayment.count({ where: { OR: [{ amountCdf: neg }, { amountUsd: neg }] } }),
  ]);
  return [
    { table: "SupplierPurchase", rows: purchases, negativeAmounts: purchasesNeg, storedDirection: "none — effect from type (Purchase −)", migrate: 0 },
    { table: "SupplierPayment", rows: sPay, negativeAmounts: sPayNeg, storedDirection: `kind = transaction TYPE, not a sign: ${JSON.stringify(Object.fromEntries(sKinds.map((k) => [k.kind, k._count])))}`, migrate: 0 },
    { table: "SupplierGoodsSettlement", rows: sSettle, negativeAmounts: sSettleNeg, storedDirection: "none — effect from type (+)", migrate: 0 },
    { table: "BranchGoodsDispatch", rows: dispatches, negativeAmounts: dispatchesNeg, storedDirection: "none — effect from type (+)", migrate: 0 },
    { table: "BranchPayment", rows: bPay, negativeAmounts: bPayNeg, storedDirection: `flowDirection IS a stored direction: ${JSON.stringify(Object.fromEntries(bFlow.map((k) => [k.flowDirection, k._count])))}`, migrate: -1 },
    { table: "BranchCashGiven", rows: cashGiven, negativeAmounts: cashGivenNeg, storedDirection: "none — effect from type (+)", migrate: 0 },
    { table: "BranchGoodsSettlement", rows: bSettle, negativeAmounts: bSettleNeg, storedDirection: "none — effect from type (−)", migrate: 0 },
    { table: "CustomerSale", rows: sales, negativeAmounts: salesNeg, storedDirection: "none — effect from type (+)", migrate: 0 },
    { table: "CustomerPayment", rows: cPay, negativeAmounts: cPayNeg, storedDirection: "none — effect from type (−)", migrate: 0 },
  ];
}

// Per-account: what production shows TODAY (the previous convention), what the new formulas give
// from the rows exactly as stored, and what they give once the Era C payments are corrected.
export async function accountComparison() {
  const [suppliers, branches, customers, repair] = await Promise.all([getSuppliersWithBalances(), getBranchesWithGoodsBalances(undefined, undefined, true), getCustomersWithBalances(), planRepair()]);
  const correctIds = new Set(repair.toCorrect.map((r) => r.id));
  const rows: { type: string; account: string; id: string; txns: number; opening: string; oldCdf: number; oldUsd: number; newCdf: number; newUsd: number; afterRepairCdf: number; afterRepairUsd: number; rowsToMigrate: number }[] = [];
  const pair = (c: number, u: number) => `${c} CDF / ${u} USD`;
  const supplierCounts = await prisma.supplier.findMany({ select: { id: true, _count: { select: { purchases: true, payments: true, goodsSettlements: true } } } });
  for (const s of suppliers) {
    const c = supplierCounts.find((x) => x.id === s.id)?._count;
    rows.push({ type: "Supplier", account: s.name, id: s.id, txns: (c?.purchases ?? 0) + (c?.payments ?? 0) + (c?.goodsSettlements ?? 0), opening: pair(s.openingCdf, s.openingUsd), oldCdf: s.balanceCdf, oldUsd: s.balanceUsd, newCdf: s.balanceCdf, newUsd: s.balanceUsd, afterRepairCdf: s.balanceCdf, afterRepairUsd: s.balanceUsd, rowsToMigrate: 0 });
  }
  const branchFull = await prisma.branch.findMany({ where: { type: "branch" }, include: { goodsDispatches: { where: { status: "approved" } }, payments: { where: { status: "approved" } }, branchGoodsSettlements: { where: { status: "approved" } }, cashGiven: true, goodsOpeningBalance: true } });
  for (const b of branches) {
    const full = branchFull.find((x) => x.id === b.id);
    const after = full ? foldBranchGoodsBalance(full.goodsDispatches, full.payments.map((p) => (correctIds.has(p.id) ? { ...p, flowDirection: "branch_to_us" } : p)), full.goodsOpeningBalance, full.branchGoodsSettlements, full.cashGiven) : { balanceCdf: b.balanceCdf, balanceUsd: b.balanceUsd };
    const toMigrate = repair.toCorrect.filter((r) => r.branchId === b.id).length + (full?.goodsOpeningBalance && (full.goodsOpeningBalance.amountCdf || full.goodsOpeningBalance.amountUsd) ? 1 : 0);
    rows.push({ type: "Branch", account: b.name, id: b.id, txns: full ? full.goodsDispatches.length + full.payments.length + full.branchGoodsSettlements.length + full.cashGiven.length : 0, opening: pair(b.openingCdf, b.openingUsd), oldCdf: -b.balanceCdf || 0, oldUsd: -b.balanceUsd || 0, newCdf: b.balanceCdf, newUsd: b.balanceUsd, afterRepairCdf: after.balanceCdf, afterRepairUsd: after.balanceUsd, rowsToMigrate: toMigrate });
  }
  const customerCounts = await prisma.customer.findMany({ select: { id: true, _count: { select: { sales: true, payments: true } } } });
  const txnsOf = (id: string) => { const n = customerCounts.find((x) => x.id === id)?._count; return (n?.sales ?? 0) + (n?.payments ?? 0); };
  for (const c of customers) rows.push({ type: "Customer", account: c.name, id: c.id, txns: txnsOf(c.id), opening: pair(c.openingCdf, c.openingUsd), oldCdf: -c.balanceCdf || 0, oldUsd: -c.balanceUsd || 0, newCdf: c.balanceCdf, newUsd: c.balanceUsd, afterRepairCdf: c.balanceCdf, afterRepairUsd: c.balanceUsd, rowsToMigrate: c.openingCdf || c.openingUsd ? 1 : 0 });
  return { rows, repair };
}

async function main() {
  if (process.argv.includes("--apply")) {
    console.error("REFUSED: --apply is not enabled in this phase. The dry run must be reviewed, a database backup confirmed, and the per-row convention marker added first (see the migration strategy). Nothing was changed.");
    process.exitCode = 2;
    return;
  }
  console.log(`ACCOUNT-BALANCE CONVENTION MIGRATION — DRY RUN (read-only)\nDatabase: ${(process.env.DATABASE_URL ?? "").replace(/:\/\/[^@]*@/, "://***@")}\n`);

  console.log("1. TRANSACTION TABLES — do stored rows carry an account direction?");
  for (const t of await transactionInventory()) console.log(`   ${t.table.padEnd(24)} rows=${String(t.rows).padEnd(6)} negative amounts=${t.negativeAmounts}  ${t.storedDirection}`);

  const openings = await planOpeningBalances();
  console.log(`\n2. OPENING BALANCES (Customer + Branch) — ${openings.length} row(s)`);
  for (const o of openings) {
    console.log(`   [${o.confidence}] ${o.accountType} ${o.account} (row ${o.rowId}) effective ${o.effectiveDate}, last saved ${o.updatedAt}`);
    console.log(`       stored: ${o.storedCdf} CDF / ${o.storedUsd} USD  = ${o.currentMeaning}   ->   new: ${o.newCdf} CDF / ${o.newUsd} USD   action: ${o.action}`);
    console.log(`       reason: ${o.reason}`);
  }
  const convert = openings.filter((o) => o.action === "convert");
  console.log(`   => to convert: ${convert.filter((o) => o.confidence === "reliable").length} reliable, ${convert.filter((o) => o.confidence !== "reliable").length} MANUAL REVIEW; unchanged (zero): ${openings.length - convert.length}`);

  const { rows, repair } = await accountComparison();
  console.log(`\n3. BRANCH PAYMENTS — ${repair.total} inspected: ${repair.alreadyCorrect} already correct, ${repair.toCorrect.length} Era C to correct, ${repair.manualReview.length} manual review`);
  for (const r of repair.toCorrect) console.log(`   CORRECT  ${r.reference} id=${r.id} ${r.branchName} ${r.date} CDF=${r.amountCdf} USD=${r.amountUsd} rate=${r.exchangeRate ?? "—"} status=${r.status}: ${r.currentDirection} -> ${r.proposedDirection}; effect CDF ${r.currentEffectCdf} -> ${r.proposedEffectCdf}, USD ${r.currentEffectUsd} -> ${r.proposedEffectUsd}`);
  for (const r of repair.manualReview) console.log(`   REVIEW   ${r.reference} id=${r.id} ${r.branchName} ${r.date} era=${r.era} CDF=${r.amountCdf} USD=${r.amountUsd} created=${r.createdAt}: stays ${r.currentDirection} (effect CDF ${r.currentEffectCdf} / USD ${r.currentEffectUsd}) until a person decides`);

  console.log(`\n4. EVERY ACCOUNT — shown today (previous convention) | new formulas on the rows as stored | after the Era C correction`);
  for (const a of rows) {
    const changed = a.oldCdf !== a.afterRepairCdf || a.oldUsd !== a.afterRepairUsd;
    console.log(`   ${a.type.padEnd(8)} ${a.account.padEnd(28)} txns=${String(a.txns).padEnd(4)} opening(business)=${a.opening.padEnd(30)} today: ${a.oldCdf} / ${a.oldUsd}  |  new: ${a.newCdf} / ${a.newUsd}  |  after repair: ${a.afterRepairCdf} / ${a.afterRepairUsd}  rowsToMigrate=${a.rowsToMigrate}${changed ? "" : "  (unchanged)"}`);
  }

  const snaps = await snapshotInventory();
  console.log(`\n5. LOCKED DOCUMENTS — never rewritten by this migration`);
  console.log(`   SavedStatement: ${snaps.savedStatements.length} (branch = previous convention: ${snaps.savedStatements.filter((s) => s.affected).length}; supplier = convention unchanged: ${snaps.savedStatements.filter((s) => !s.affected).length})`);
  for (const s of snaps.savedStatements.filter((x) => x.affected)) console.log(`     ${s.id} ${s.kind} "${s.entityName}" ${s.periodLabel} generated ${s.generatedAt}${s.deleted ? " (deleted)" : ""}`);
  console.log(`   GeneratedReport: ${snaps.generatedReports.length} (containing Branch/Customer balances or Receive Cash: ${snaps.generatedReports.filter((r) => r.affected).length})`);
  for (const r of snaps.generatedReports.filter((x) => x.affected)) console.log(`     ${r.documentNo} ${r.slug} "${r.filterLabel}" generated ${r.generatedAt}${r.deleted ? " (deleted)" : ""}`);

  const recon = [...(await reconcileSuppliers()), ...(await reconcileBranches()), ...(await reconcileCustomers())];
  const bad = recon.filter((c) => c.mismatches.length);
  console.log(`\n6. RECONCILIATION (raw rows = list = reader = statement = report = pop-up): ${recon.length - bad.length}/${recon.length} accounts reconcile`);
  for (const c of bad) console.log(`   ✖ ${c.kind} ${c.name}: ${c.mismatches.join("; ")}`);

  console.log(`\nSUMMARY — rows that WOULD change: ${convert.filter((o) => o.confidence === "reliable").length} opening balance(s) + ${repair.toCorrect.length} Branch Payment(s); manual review: ${convert.filter((o) => o.confidence !== "reliable").length} opening + ${repair.manualReview.length} payment(s); transaction rows rewritten: 0; documents rewritten: 0.`);
  console.log("DRY RUN — nothing was changed.");
}

if (require.main === module) {
  main().finally(() => prisma.$disconnect());
}
