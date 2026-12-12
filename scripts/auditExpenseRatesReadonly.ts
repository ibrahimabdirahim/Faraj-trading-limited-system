// READ ONLY. Every expense record, its saved and Finance rates, what it converts to, and which records have NO rate (for the owner to review).
// It changes nothing and back-fills nothing. Every query runs inside a READ ONLY transaction, so Postgres itself refuses any write.
// Run:  npx tsx scripts/auditExpenseRatesReadonly.ts [--csv=<file>]
//   --csv=<file>  also writes every record with all its fields.
import fs from "node:fs";
import { prisma } from "../lib/db";
import { buildExpenseRateAudit, expenseRateAuditCsv, type ExpenseAuditRow } from "../lib/expenseRateAudit";

async function main() {
  let rows: ExpenseAuditRow[] = [];
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    rows = await buildExpenseRateAudit(tx);
  }, { timeout: 120_000 });

  console.log("EXPENSE EXCHANGE-RATE AUDIT (read only)\n");
  for (const kind of ["Company expense", "Opening balance", "Branch expense record", "Daily report expense"] as const) {
    const own = rows.filter((r) => r.kind === kind);
    const n = (s: ExpenseAuditRow["status"]) => own.filter((r) => r.status === s).length;
    console.log(`${kind}: ${own.length} — Saved Rate ${n("Saved Rate")} · Finance Historical Rate ${n("Finance Historical Rate")} · Missing Rate ${n("Missing Rate")}`);
  }
  const missing = rows.filter((r) => r.status === "Missing Rate" && r.originalAmount !== 0);
  console.log(`\nRECORDS WITH NO RATE — for manual review: ${missing.length}`);
  for (const r of missing) console.log(`  ${r.date}  ${r.reference.padEnd(16)} ${r.originalAmount.toLocaleString("en-US")} ${r.originalCurrency}  ${r.category} · ${r.branch}  [${r.kind}, ${r.recordStatus}]  id=${r.expenseId}`);

  const file = process.argv.find((a) => a.startsWith("--csv="))?.slice(6);
  if (file) { fs.writeFileSync(file, expenseRateAuditCsv(rows)); console.log(`\nAll ${rows.length} records written to ${file}`); }
}

main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
