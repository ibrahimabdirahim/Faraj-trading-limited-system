// Account-balance convention migration — OPENING BALANCES (2026-09-22, marker-column strategy).
//
// Final business formulas (one convention for old and new data alike):
//   Supplier = Opening − Purchases + Supplier Payments − Cash Received + Goods Settlements
//   Branch   = Opening + Goods Dispatched + Cash Given − Branch Payments − Goods Settlements
//   Customer = Opening + Sales − Customer Payments
//
// What is physically stored, and therefore what CAN need migrating:
//   • Transaction rows store AMOUNTS (always ≥ 0), never a signed account effect — their effect
//     comes from the transaction TYPE (lib/accountSigns.ts). Nothing to rewrite there.
//   • CustomerOpeningBalance / BranchGoodsOpeningBalance amounts were written "−X = owes X". Each
//     row now carries a `convention` marker ("legacy" | "business"); the folds read every row by
//     its own marker. THIS script converts a reviewed legacy row: value negated AND marker set to
//     "business" in ONE guarded UPDATE, so a row can never be converted twice. Target state:
//     database opening = business opening, after which the legacy branch is deleted from the code.
//   • BranchPayment.flowDirection (Era C rows) is repaired by its own script,
//     scripts/fix-branch-payment-flow-direction.ts — reported here, never changed here.
//   • SavedStatement / GeneratedReport are locked issued documents: inventoried, NEVER rewritten.
//
// Modes:
//   (default) / --dry-run   read-only report. Changes nothing.
//   --apply --confirm-backup --openings=<id,id,...>
//        Converts ONLY the listed row ids, and only if each is still legacy, still holds exactly
//        the value the dry run showed, and is classified reliable. Anything else aborts the whole
//        transaction — nothing is half-applied. Zero-amount legacy rows get their marker normalised
//        (0 is 0 in both conventions). MANUAL REVIEW rows are never touched by any mode.
//   --rollback --confirm-backup
//        Reverses exactly what --apply logged (newest first), row by row, only where the row still
//        holds the migrated value.
// Every changed row is written to AuditLog with its id, old value, new value, reason, migration
// type and timestamp. updatedAt/updatedById, ids, dates and notes are never modified (raw UPDATE).
import type { PrismaClient } from "@prisma/client";
import { prisma } from "../lib/db";
import { getSuppliersWithBalances, getBranchesWithGoodsBalances, foldBranchGoodsBalance } from "../lib/metrics";
import { getCustomersWithBalances } from "../lib/customers";
import { storedOpeningBalanceSign, OPENING_CONVENTION_BUSINESS, OPENING_CONVENTION_LEGACY } from "../lib/accountSigns";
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
  // convert = negate value + mark business | marker-only = 0 stays 0, mark business | done = already business
  action: "convert" | "marker-only" | "done"; confidence: "reliable" | "MANUAL REVIEW"; reason: string;
  convention: string; effectiveDate: string; updatedAt: string;
  // Every AuditLog entry that ever touched this row — the evidence behind a "reliable" rating.
  evidence: string[];
};
export const MIGRATION_TAG = "ACCOUNT-CONVENTION-MIGRATION";

const flip = (n: number) => storedOpeningBalanceSign() * n || 0;
const meaning = (cdf: number, usd: number, who: string) => {
  const s = cdf || usd;
  return s === 0 ? "no opening amount" : s < 0 ? `${who} owes Faraj` : `Faraj owes ${who} (credit)`;
};

// `scope` exists for the regression tests only (their own throwaway accounts); the CLI never passes it.
export async function planOpeningBalances(scope?: { branchIds?: string[]; customerIds?: string[] }): Promise<OpeningPlanRow[]> {
  const [branchRows, customerRows] = await Promise.all([
    prisma.branchGoodsOpeningBalance.findMany({ where: scope ? { branchId: { in: scope.branchIds ?? [] } } : {}, include: { branch: { select: { name: true } } }, orderBy: { createdAt: "asc" } }),
    prisma.customerOpeningBalance.findMany({ where: scope ? { customerId: { in: scope.customerIds ?? [] } } : {}, include: { customer: { select: { name: true } } }, orderBy: { createdAt: "asc" } }),
  ]);
  const evidenceFor = async (entity: string, ownerId: string) => (await prisma.auditLog.findMany({ where: { entity, OR: [{ newValues: { contains: ownerId } }, { previousValues: { contains: ownerId } }] }, orderBy: { createdAt: "asc" }, select: { createdAt: true, action: true, detail: true } }))
    .map((e) => `${e.createdAt.toISOString()} ${e.action}: ${e.detail}`);
  const out: OpeningPlanRow[] = [];
  const base = (r: { id: string; amountCdf: number; amountUsd: number; effectiveDate: Date; updatedAt: Date; convention: string }) => ({
    rowId: r.id, storedCdf: r.amountCdf, storedUsd: r.amountUsd, convention: r.convention,
    newCdf: r.convention === OPENING_CONVENTION_BUSINESS ? r.amountCdf : flip(r.amountCdf), newUsd: r.convention === OPENING_CONVENTION_BUSINESS ? r.amountUsd : flip(r.amountUsd),
    effectiveDate: fmtDateInput(r.effectiveDate), updatedAt: r.updatedAt.toISOString(),
  });
  for (const r of branchRows) {
    const zero = r.amountCdf === 0 && r.amountUsd === 0, sample = r.amountCdf || r.amountUsd, viaToggle = r.updatedAt >= BRANCH_TOGGLE_SINCE;
    const mixed = r.amountCdf * r.amountUsd < 0;
    const reliable = zero || (!mixed && (sample < 0 || viaToggle));
    const done = r.convention === OPENING_CONVENTION_BUSINESS;
    out.push({
      accountType: "Branch", accountId: r.branchId, account: r.branch.name, ...base(r), evidence: await evidenceFor("BranchGoodsOpeningBalance", r.branchId),
      currentMeaning: done ? "already BUSINESS: +X = branch owes Faraj" : meaning(r.amountCdf, r.amountUsd, "branch"), action: done ? "done" : zero ? "marker-only" : "convert", confidence: done || reliable ? "reliable" : "MANUAL REVIEW",
      reason: done ? "already stored in the business convention — never converted again"
        : zero ? "0 is 0 in both conventions — only the marker is normalised"
        : mixed ? "CDF and USD carry opposite signs — confirm each with the branch before converting"
        : sample < 0 ? "stored −X was always 'branch owes X' (typed '−' or the 'Branch owes us' toggle) → +X under positive = owes Faraj"
        : viaToggle ? "stored +X saved through the explicit 'We owe branch' toggle → −X (Faraj owes the branch)"
        : "stored +X typed by hand BEFORE the toggle existed (and possibly under on-screen text that said '+ = owed') — it may really be a DEBT; confirm with the business before converting",
    });
  }
  for (const r of customerRows) {
    const zero = r.amountCdf === 0 && r.amountUsd === 0, sample = r.amountCdf || r.amountUsd, mixed = r.amountCdf * r.amountUsd < 0;
    const reliable = zero || (!mixed && sample < 0);
    const done = r.convention === OPENING_CONVENTION_BUSINESS;
    out.push({
      accountType: "Customer", accountId: r.customerId, account: r.customer.name, ...base(r), evidence: await evidenceFor("CustomerOpeningBalance", r.customerId),
      currentMeaning: done ? "already BUSINESS: +X = customer owes Faraj" : meaning(r.amountCdf, r.amountUsd, "customer"), action: done ? "done" : zero ? "marker-only" : "convert", confidence: done || reliable ? "reliable" : "MANUAL REVIEW",
      reason: done ? "already stored in the business convention — never converted again"
        : zero ? "0 is 0 in both conventions — only the marker is normalised"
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
    const toMigrate = repair.toCorrect.filter((r) => r.branchId === b.id).length + (full?.goodsOpeningBalance && full.goodsOpeningBalance.convention !== OPENING_CONVENTION_BUSINESS && (full.goodsOpeningBalance.amountCdf || full.goodsOpeningBalance.amountUsd) ? 1 : 0);
    rows.push({ type: "Branch", account: b.name, id: b.id, txns: full ? full.goodsDispatches.length + full.payments.length + full.branchGoodsSettlements.length + full.cashGiven.length : 0, opening: pair(b.openingCdf, b.openingUsd), oldCdf: -b.balanceCdf || 0, oldUsd: -b.balanceUsd || 0, newCdf: b.balanceCdf, newUsd: b.balanceUsd, afterRepairCdf: after.balanceCdf, afterRepairUsd: after.balanceUsd, rowsToMigrate: toMigrate });
  }
  const legacyCustomerIds = new Set((await prisma.customerOpeningBalance.findMany({ where: { convention: OPENING_CONVENTION_LEGACY, OR: [{ amountCdf: { not: 0 } }, { amountUsd: { not: 0 } }] }, select: { customerId: true } })).map((r) => r.customerId));
  const customerCounts = await prisma.customer.findMany({ select: { id: true, _count: { select: { sales: true, payments: true } } } });
  const txnsOf = (id: string) => { const n = customerCounts.find((x) => x.id === id)?._count; return (n?.sales ?? 0) + (n?.payments ?? 0); };
  for (const c of customers) rows.push({ type: "Customer", account: c.name, id: c.id, txns: txnsOf(c.id), opening: pair(c.openingCdf, c.openingUsd), oldCdf: -c.balanceCdf || 0, oldUsd: -c.balanceUsd || 0, newCdf: c.balanceCdf, newUsd: c.balanceUsd, afterRepairCdf: c.balanceCdf, afterRepairUsd: c.balanceUsd, rowsToMigrate: legacyCustomerIds.has(c.id) ? 1 : 0 });
  return { rows, repair };
}

const TABLE = { Branch: "BranchGoodsOpeningBalance", Customer: "CustomerOpeningBalance" } as const;
export type ChangeLog = { migrationType: "opening-balance-convert" | "opening-balance-marker-only" | "opening-balance-rollback"; table: string; rowId: string; account: string; old: { amountCdf: number; amountUsd: number; convention: string }; new: { amountCdf: number; amountUsd: number; convention: string }; reason: string; timestamp: string };

// ONE guarded raw UPDATE per row: it matches only a row that is STILL in the expected convention
// AND still holds exactly the expected amounts, and writes the amounts and the marker together —
// so it can never convert a row twice, never act on a value that changed after the dry run, and
// (being raw SQL) never touches updatedAt / updatedById / dates / notes.
async function guardedUpdate(tx: Pick<PrismaClient, "$executeRaw">, accountType: "Branch" | "Customer", rowId: string, from: ChangeLog["old"], to: ChangeLog["new"]): Promise<number> {
  return accountType === "Branch"
    ? tx.$executeRaw`UPDATE "BranchGoodsOpeningBalance" SET "amountCdf" = ${to.amountCdf}, "amountUsd" = ${to.amountUsd}, "convention" = ${to.convention} WHERE "id" = ${rowId} AND "convention" = ${from.convention} AND "amountCdf" = ${from.amountCdf} AND "amountUsd" = ${from.amountUsd}`
    : tx.$executeRaw`UPDATE "CustomerOpeningBalance" SET "amountCdf" = ${to.amountCdf}, "amountUsd" = ${to.amountUsd}, "convention" = ${to.convention} WHERE "id" = ${rowId} AND "convention" = ${from.convention} AND "amountCdf" = ${from.amountCdf} AND "amountUsd" = ${from.amountUsd}`;
}

// Converts ONLY `approvedRowIds`. Throws (rolling the whole transaction back) if an approved id is
// unknown, is not classified reliable, or no longer matches the planned value — nothing is ever
// half-applied. Zero-amount legacy rows in the plan get their marker normalised. Rows already
// "business" are skipped (idempotent: a second run changes 0 rows and logs nothing).
export async function applyOpeningMigration(plan: OpeningPlanRow[], approvedRowIds: string[], db: PrismaClient = prisma as unknown as PrismaClient): Promise<ChangeLog[]> {
  const byId = new Map(plan.map((r) => [r.rowId, r]));
  for (const id of approvedRowIds) {
    const r = byId.get(id);
    if (!r) throw new Error(`approved opening row ${id} does not exist in the plan — aborting, nothing changed`);
    if (r.action === "convert" && r.confidence !== "reliable") throw new Error(`approved opening row ${id} (${r.account}) is MANUAL REVIEW — it can only be resolved by a person re-saving it through the form. Aborting, nothing changed`);
  }
  const approved = new Set(approvedRowIds);
  const work = plan.filter((r) => (r.action === "convert" && r.confidence === "reliable" && approved.has(r.rowId)) || r.action === "marker-only");
  return db.$transaction(async (tx) => {
    const logs: ChangeLog[] = [];
    for (const r of work) {
      const from = { amountCdf: r.storedCdf, amountUsd: r.storedUsd, convention: OPENING_CONVENTION_LEGACY };
      const to = { amountCdf: r.newCdf, amountUsd: r.newUsd, convention: OPENING_CONVENTION_BUSINESS };
      const count = await guardedUpdate(tx, r.accountType, r.rowId, from, to);
      if (count === 0 && r.action === "convert") throw new Error(`opening row ${r.rowId} (${r.account}) no longer matches the dry run (value or marker changed) — aborting, nothing changed`);
      if (count === 0) continue;
      const log: ChangeLog = { migrationType: r.action === "convert" ? "opening-balance-convert" : "opening-balance-marker-only", table: TABLE[r.accountType], rowId: r.rowId, account: r.account, old: from, new: to, reason: r.reason, timestamp: new Date().toISOString() };
      await tx.auditLog.create({ data: { action: "update", entity: TABLE[r.accountType], detail: `${MIGRATION_TAG} ${log.migrationType}: ${r.account} row ${r.rowId}: ${from.amountCdf} CDF / ${from.amountUsd} USD (legacy) -> ${to.amountCdf} CDF / ${to.amountUsd} USD (business). ${r.reason}`, previousValues: JSON.stringify({ id: r.rowId, accountId: r.accountId, ...from }), newValues: JSON.stringify({ id: r.rowId, accountId: r.accountId, ...to }) } });
      logs.push(log);
    }
    return logs;
  });
}

// Reverses what applyOpeningMigration logged, newest first, only where the row STILL holds the
// migrated value — so it is idempotent too, and never clobbers a row someone has re-saved since.
export async function rollbackOpeningMigration(db: PrismaClient = prisma as unknown as PrismaClient, scope?: { rowIds: string[] }): Promise<ChangeLog[]> {
  const entries = await db.auditLog.findMany({ where: { entity: { in: Object.values(TABLE) }, detail: { startsWith: `${MIGRATION_TAG} opening-balance-` } }, orderBy: { createdAt: "desc" } });
  return db.$transaction(async (tx) => {
    const logs: ChangeLog[] = [], seen = new Set<string>();
    for (const e of entries) {
      if (e.detail.startsWith(`${MIGRATION_TAG} opening-balance-rollback`)) continue;
      const migrated = JSON.parse(e.newValues ?? "{}"), original = JSON.parse(e.previousValues ?? "{}");
      if (!migrated.id || seen.has(migrated.id) || (scope && !scope.rowIds.includes(migrated.id))) continue;
      seen.add(migrated.id);
      const accountType = e.entity === TABLE.Branch ? "Branch" : "Customer";
      const from = { amountCdf: migrated.amountCdf, amountUsd: migrated.amountUsd, convention: migrated.convention }, to = { amountCdf: original.amountCdf, amountUsd: original.amountUsd, convention: original.convention };
      if ((await guardedUpdate(tx, accountType, migrated.id, from, to)) === 0) continue;
      const log: ChangeLog = { migrationType: "opening-balance-rollback", table: e.entity, rowId: migrated.id, account: migrated.accountId ?? "", old: from, new: to, reason: `rollback of AuditLog ${e.id}`, timestamp: new Date().toISOString() };
      await tx.auditLog.create({ data: { action: "update", entity: e.entity, detail: `${MIGRATION_TAG} opening-balance-rollback: row ${migrated.id}: ${from.amountCdf} CDF / ${from.amountUsd} USD (business) -> ${to.amountCdf} CDF / ${to.amountUsd} USD (legacy). Reverses AuditLog ${e.id}`, previousValues: JSON.stringify({ id: migrated.id, ...from }), newValues: JSON.stringify({ id: migrated.id, ...to }) } });
      logs.push(log);
    }
    return logs;
  });
}

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];

async function main() {
  const apply = process.argv.includes("--apply"), rollback = process.argv.includes("--rollback");
  console.log(`ACCOUNT-BALANCE CONVENTION MIGRATION — ${apply ? "APPLY (opening balances)" : rollback ? "ROLLBACK (opening balances)" : "DRY RUN (read-only)"}\nDatabase: ${(process.env.DATABASE_URL ?? "").replace(/:\/\/[^@]*@/, "://***@")}\n`);
  if ((apply || rollback) && !process.argv.includes("--confirm-backup")) {
    console.error("REFUSED: pass --confirm-backup ONLY after verifying that a current database backup/snapshot exists. Nothing was changed.");
    process.exitCode = 2; return;
  }
  if (rollback) {
    const logs = await rollbackOpeningMigration();
    console.log(`Rolled back ${logs.length} row(s):`); for (const l of logs) console.log("  " + JSON.stringify(l));
    return;
  }

  console.log("1. TRANSACTION TABLES — do stored rows carry an account direction?");
  for (const t of await transactionInventory()) console.log(`   ${t.table.padEnd(24)} rows=${String(t.rows).padEnd(6)} negative amounts=${t.negativeAmounts}  ${t.storedDirection}`);

  const openings = await planOpeningBalances();
  const groups: [string, (o: OpeningPlanRow) => boolean][] = [
    ["RELIABLE — would convert (only when its id is passed to --openings)", (o) => o.action === "convert" && o.confidence === "reliable"],
    ["MANUAL_REVIEW — NEVER converted by this script; stays legacy until a person re-saves it through the form", (o) => o.action === "convert" && o.confidence !== "reliable"],
    ["UNCHANGED VALUE — zero amount, marker normalised only", (o) => o.action === "marker-only"],
    ["ALREADY BUSINESS — done, never touched again", (o) => o.action === "done"],
  ];
  console.log(`\n2. OPENING BALANCES (Customer + Branch) — ${openings.length} row(s)`);
  for (const [title, pick] of groups) {
    const rows = openings.filter(pick);
    console.log(`\n   ${title}: ${rows.length}`);
    for (const o of rows) {
      console.log(`     ID ${o.rowId} | ${o.accountType} ${o.account} | effective ${o.effectiveDate} | last saved ${o.updatedAt} | marker ${o.convention}`);
      console.log(`        old: ${o.storedCdf} CDF / ${o.storedUsd} USD (${o.currentMeaning})  ->  new: ${o.newCdf} CDF / ${o.newUsd} USD`);
      console.log(`        reason: ${o.reason}`);
      for (const e of o.evidence) console.log(`        audit: ${e.slice(0, 220)}`);
      if (o.action === "convert" && o.evidence.length === 0) console.log("        audit: (no audit entries found for this row)");
    }
  }
  const reliableIds = openings.filter(groups[0][1]).map((o) => o.rowId);

  const { rows, repair } = await accountComparison();
  console.log(`\n3. BRANCH PAYMENTS (changed only by scripts/fix-branch-payment-flow-direction.ts) — ${repair.total} inspected`);
  console.log(`\n   RELIABLE — would convert us_to_branch -> branch_to_us: ${repair.toCorrect.length}`);
  for (const r of repair.toCorrect) console.log(`     ID ${r.id} | ${r.reference} | ${r.branchName} | ${r.date} | CDF=${r.amountCdf} USD=${r.amountUsd} rate=${r.exchangeRate ?? "—"} status=${r.status} | old: ${r.currentDirection} (effect CDF ${r.currentEffectCdf} / USD ${r.currentEffectUsd}) -> new: ${r.proposedDirection} (effect CDF ${r.proposedEffectCdf} / USD ${r.proposedEffectUsd}) | reason: written mechanically in Era C; a Branch Payment must REDUCE what the branch owes`);
  console.log(`\n   MANUAL_REVIEW — never changed automatically: ${repair.manualReview.length}`);
  for (const r of repair.manualReview) console.log(`     ID ${r.id} | ${r.reference} | ${r.branchName} | ${r.date} | era ${r.era} | CDF=${r.amountCdf} USD=${r.amountUsd} created=${r.createdAt} | stays ${r.currentDirection} (effect CDF ${r.currentEffectCdf} / USD ${r.currentEffectUsd})`);
  console.log(`\n   UNCHANGED — already branch_to_us: ${repair.alreadyCorrect}`);

  if (apply) {
    const approved = (arg("openings") ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    if (approved.length === 0) { console.error("\nREFUSED: --apply needs --openings=<id,id,...> — the exact reviewed row ids. Nothing was changed."); process.exitCode = 2; return; }
    const logs = await applyOpeningMigration(openings, approved);
    console.log(`\nAPPLIED — ${logs.length} row(s) changed (each also written to AuditLog):`);
    for (const l of logs) console.log("  " + JSON.stringify(l));
    console.log("Re-run without flags to see the new state; run scripts/reconcile-account-balances.ts to verify.");
    return;
  }

  console.log(`\n4. EVERY ACCOUNT — balance now | after the opening conversion changes nothing (value+marker move together) | after the Era C payment repair`);
  for (const a of rows) console.log(`   ${a.type.padEnd(8)} ${a.account.padEnd(28)} txns=${String(a.txns).padEnd(4)} opening(business)=${a.opening.padEnd(30)} now: ${a.newCdf} / ${a.newUsd}  |  after payment repair: ${a.afterRepairCdf} / ${a.afterRepairUsd}${a.newCdf === a.afterRepairCdf && a.newUsd === a.afterRepairUsd ? "  (unchanged)" : ""}`);

  const snaps = await snapshotInventory();
  console.log(`\n5. LOCKED DOCUMENTS — never rewritten by any mode of this script`);
  console.log(`   SavedStatement: ${snaps.savedStatements.length} (branch, issued under the previous convention: ${snaps.savedStatements.filter((x) => x.affected).length}; supplier, convention unchanged: ${snaps.savedStatements.filter((x) => !x.affected).length})`);
  console.log(`   GeneratedReport: ${snaps.generatedReports.length} (containing Branch/Customer balances or Receive Cash: ${snaps.generatedReports.filter((r) => r.affected).length})`);

  const recon = [...(await reconcileSuppliers()), ...(await reconcileBranches()), ...(await reconcileCustomers())];
  const bad = recon.filter((c) => c.mismatches.length);
  console.log(`\n6. RECONCILIATION (raw rows = list = reader = statement = report = pop-up): ${recon.length - bad.length}/${recon.length} accounts reconcile`);
  for (const c of bad) console.log(`   ✖ ${c.kind} ${c.name}: ${c.mismatches.join("; ")}`);

  const legacyLeft = openings.filter((o) => o.convention !== OPENING_CONVENTION_BUSINESS).length;
  console.log(`\nSUMMARY — opening rows: ${reliableIds.length} reliable to convert, ${openings.filter(groups[1][1]).length} MANUAL_REVIEW, ${openings.filter(groups[2][1]).length} marker-only, ${openings.filter(groups[3][1]).length} already business (legacy rows remaining: ${legacyLeft}). Branch Payments: ${repair.toCorrect.length} to convert, ${repair.manualReview.length} MANUAL_REVIEW, ${repair.alreadyCorrect} unchanged. Transaction rows rewritten: 0. Documents rewritten: 0.`);
  if (reliableIds.length) console.log(`\nAfter review AND a verified backup, the opening-balance command would be:\n  npx tsx scripts/migrate-account-balance-convention.ts --apply --confirm-backup --openings=${reliableIds.join(",")}`);
  console.log("\nDRY RUN — nothing was changed.");
}

if (require.main === module) {
  main().finally(() => prisma.$disconnect());
}
