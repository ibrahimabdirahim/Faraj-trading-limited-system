// Reclassify the SYSTEM-GENERATED payment-charge expenses (CompanyExpense rows created by approved payments: sourceType set) from the old
// category "Bank & Transaction Charges" to "Operating Expenses" (S6, 2026-11-17).
//
// WHAT CHANGES: exactly one column per row — categoryId (and the optimistic-concurrency `version`). Amount, currency, date, description, notes,
// status, approval / cancellation fields, branch, source link and exchange rate are never touched; no row is created, deleted or duplicated; one
// AuditLog entry per row records old → new category so the change is fully reversible (--rollback restores only rows still in the new category).
// WHAT IS NOT TOUCHED: manually-entered expenses that merely use the old category (listed, never moved), supplier purchases and inventory costs.
// The old category is kept (history), just emptied of system rows.
//
// DRY RUN BY DEFAULT (read-only). --apply needs --confirm-backup. It refuses any database that is not local unless the owner has separately
// approved the exact production command (--allow-production is then required as well). Credentials are never printed.
import { prisma } from "../lib/db";

const OLD = "Bank & Transaction Charges", NEW = "Operating Expenses", TAG = "[charge-reclassification 2026-11-17]";
const SOURCES = ["supplierPayment", "declarerPayment", "transportPayment", "driverPayment", "branchPayment", "branchCashGiven", "branchToBranchPayment"];
const has = (f: string) => process.argv.includes(f);

async function main() {
  const apply = has("--apply"), rollback = has("--rollback");
  const url = process.env.DATABASE_URL ?? ""; const local = /localhost|127\.0\.0\.1/.test(url);
  console.log(`PAYMENT-CHARGE RECLASSIFICATION — ${apply ? "APPLY" : rollback ? "ROLLBACK" : "DRY RUN (read-only)"} — ${local ? "local database" : "NON-LOCAL database"}`);
  if ((apply || rollback) && !has("--confirm-backup")) { console.error("REFUSED: --apply/--rollback need --confirm-backup (a verified backup). Nothing was changed."); process.exitCode = 2; return; }
  if ((apply || rollback) && !local && !has("--allow-production")) { console.error("REFUSED: not a local database and --allow-production was not given. Nothing was changed."); process.exitCode = 2; return; }

  const [oldCat, newCat] = await Promise.all([prisma.expenseCategory.findUnique({ where: { name: OLD } }), prisma.expenseCategory.findUnique({ where: { name: NEW } })]);
  if (!oldCat) { console.log(`No "${OLD}" category exists — nothing to reclassify.`); return; }

  if (rollback) {
    const logs = await prisma.auditLog.findMany({ where: { entity: "CompanyExpense", detail: { startsWith: `${TAG} ` } }, orderBy: { createdAt: "desc" } });
    let restored = 0;
    for (const l of logs) {
      const m = /row (\S+): (.+?) -> (.+)$/.exec(l.detail); if (!m || !newCat) continue;
      const r = await prisma.companyExpense.updateMany({ where: { id: m[1], categoryId: newCat.id }, data: { categoryId: oldCat.id, version: { increment: 1 } } });
      if (r.count) { restored++; await prisma.auditLog.create({ data: { action: "update", entity: "CompanyExpense", detail: `${TAG} rollback row ${m[1]}: ${NEW} -> ${OLD}` } }); }
    }
    console.log(`Restored ${restored} row(s) to "${OLD}".`); return;
  }

  const rows = await prisma.companyExpense.findMany({ where: { categoryId: oldCat.id }, select: { id: true, seq: true, sourceType: true, amount: true, currency: true, status: true, date: true } });
  const system = rows.filter((r) => r.sourceType && SOURCES.includes(r.sourceType)), manual = rows.length - system.length;
  const by = new Map<string, { n: number; amt: number }>();
  for (const r of system) { const k = `${r.currency}/${r.status}`; const e = by.get(k) ?? { n: 0, amt: 0 }; e.n++; e.amt += r.amount; by.set(k, e); }
  console.log(`Rows in "${OLD}": ${rows.length} — system-generated charge rows to move: ${system.length}; manually-entered rows left as they are: ${manual}.`);
  for (const [k, v] of [...by].sort()) console.log(`  ${k}: ${v.n} row(s), amount ${v.amt}`);
  console.log(`Target category "${NEW}": ${newCat ? "exists (reused)" : "does not exist yet (will be created on --apply; new charges create it automatically too)"}.`);
  if (!apply) { console.log("DRY RUN — nothing was changed. Review, take a verified backup, then re-run with --apply --confirm-backup."); return; }

  const before = system.reduce((a, r) => a + r.amount, 0);
  await prisma.$transaction(async (tx) => {
    const target = newCat ?? await tx.expenseCategory.create({ data: { name: NEW, description: "Operating expenses, including bank and transaction charges paid with payments" } });
    for (const r of system) {
      await tx.companyExpense.update({ where: { id: r.id }, data: { categoryId: target.id, version: { increment: 1 } } });
      await tx.auditLog.create({ data: { action: "update", entity: "CompanyExpense", detail: `${TAG} row ${r.id}: ${OLD} -> ${NEW}`, previousValues: JSON.stringify({ category: OLD }), newValues: JSON.stringify({ category: NEW }) } });
    }
  });
  const after = await prisma.companyExpense.findMany({ where: { id: { in: system.map((r) => r.id) } }, select: { amount: true, category: { select: { name: true } } } });
  console.log(`APPLIED: ${after.filter((r) => r.category.name === NEW).length}/${system.length} row(s) now in "${NEW}"; total amount before ${before}, after ${after.reduce((a, r) => a + r.amount, 0)} (unchanged).`);
}
main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
