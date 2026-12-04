// GLOBAL Declarer reconciliation — the reviewed, all-declarers move onto the definitive workflow (PURCHASE = declaration charge, DISPATCH = inventory only). See lib/declarerGlobalReconcile.ts.
//
//   REPORT (read-only, the default — Phases 1-3):
//     npx tsx scripts/declarerGlobalReconcile.ts [--declarer <id>]... [--json report.json]
//   APPLY (Phase 4 — only after the report has been reviewed and approved; needs the report's plan hash):
//     npx tsx scripts/declarerGlobalReconcile.ts --apply --plan-hash <hash> [--declarer <id>]...
//
// Refuses anything but a local test database unless ALLOW_NON_LOCAL=1 (set it deliberately, for the production Shell, only for the REPORT until approval).
// REPORT writes nothing. APPLY processes each declarer in its own transaction, refuses a declarer with a blocker, refuses if the plan changed since it was reviewed, and rolls a declarer back if its
// resulting balance differs from the one the report promised.
import "./ensureServerOnlyStub";
import fs from "node:fs";
import { prisma } from "../lib/db";
import { planGlobalReconciliation, applyGlobalReconciliation, type DeclarerPlan } from "../lib/declarerGlobalReconcile";

const arg = (name: string) => process.argv.flatMap((a, i, all) => (a === name && all[i + 1] ? [all[i + 1]] : []));
const n = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: 2 });
const cur = (m: Record<string, number>) => Object.entries(m).map(([c, v]) => `${n(v)} ${c}`).join(" + ") || "0";

function print(p: DeclarerPlan) {
  console.log(`\n══ ${p.declarer}  (${p.declarerId})`);
  console.log(`   closing balance  CURRENT  ${n(p.current.cdf)} FC / ${n(p.current.usd)} USD`);
  console.log(`                    EXPECTED ${n(p.expected.cdf)} FC / ${n(p.expected.usd)} USD   (difference ${n(p.expected.cdf - p.current.cdf)} FC / ${n(p.expected.usd - p.current.usd)} USD)`);
  console.log(`   purchases already on the new rule: ${p.alreadyNewRule}; purchases to move: ${p.purchases.length}; approved dispatch charges to reverse: ${p.dispatches.length}`);
  for (const x of p.purchases) console.log(`   PURCHASE ${x.reference.padEnd(14)} ${x.date} ${x.currency} rate ${x.exchangeRate ?? "—"}  declaration value ${n(x.declarationValue)}  already charged by dispatches ${n(x.chargedByDispatches)}  → proposed debit ${n(x.proposedDebit)}${x.note ? `   [${x.note}]` : ""}`);
  for (const x of p.dispatches) console.log(`   DISPATCH ${x.reference.padEnd(14)} ${x.date}  reverse ${cur(x.reversal)}  drawn from ${x.drawsFrom.join(", ") || "—"}${x.note ? `   [${x.note}]` : ""}`);
  for (const w of p.warnings) console.log(`   ⚠ ${w}`);
  for (const b of p.blockers) console.log(`   ✖ BLOCKER: ${b}`);
  console.log(`   rollback: restore ${p.rollback.dispatches.length} dispatch snapshot(s) and unflag ${p.rollback.purchaseIds.length} purchase(s) (the JSON report holds them)`);
}

(async () => {
  const url = process.env.DATABASE_URL ?? "";
  if (process.env.ALLOW_NON_LOCAL !== "1" && !(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { console.error("Refusing: DATABASE_URL is not a local test database."); process.exit(2); }
  const declarerIds = arg("--declarer").length ? arg("--declarer") : undefined;
  if (process.argv.includes("--apply")) {
    const hash = arg("--plan-hash")[0];
    if (!hash) { console.error("--apply needs --plan-hash <hash from the reviewed report>"); process.exit(2); }
    const results = await applyGlobalReconciliation(hash, { declarerIds });
    for (const r of results) console.log(`${r.status.toUpperCase().padEnd(8)} ${r.declarer}${r.before && r.after ? `  ${n(r.before.cdf)} FC / ${n(r.before.usd)} USD → ${n(r.after.cdf)} FC / ${n(r.after.usd)} USD` : ""}${r.reason ? `  — ${r.reason}` : ""}`);
    await prisma.$disconnect(); process.exit(results.some((r) => r.status === "failed") ? 1 : 0);
  }
  const plan = await planGlobalReconciliation({ declarerIds });
  console.log(`GLOBAL DECLARER RECONCILIATION — REPORT (read-only)  generated ${plan.generatedAt}\n`);
  console.log("declarer".padEnd(24), "purchases".padStart(9), "dispatches".padStart(10), "current FC".padStart(16), "expected FC".padStart(16), "current USD".padStart(13), "expected USD".padStart(13), " status");
  for (const p of plan.declarers) console.log(p.declarer.slice(0, 23).padEnd(24), String(p.purchases.length).padStart(9), String(p.dispatches.length).padStart(10), n(p.current.cdf).padStart(16), n(p.expected.cdf).padStart(16), n(p.current.usd).padStart(13), n(p.expected.usd).padStart(13), p.blockers.length ? " BLOCKED" : p.warnings.length ? " review" : " ok");
  for (const p of plan.declarers) print(p);
  const out = arg("--json")[0];
  if (out) { fs.writeFileSync(out, JSON.stringify(plan, null, 2)); console.log(`\nfull report (with rollback snapshots) written to ${out}`); }
  console.log(`\nPLAN HASH: ${plan.planHash}   (apply needs exactly this; it changes if any record changes)`);
  await prisma.$disconnect(); process.exit(0);
})();
