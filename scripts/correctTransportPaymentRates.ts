// APPROVED CORRECTION of transport / driver payments saved without an exchange rate. DRY RUN unless every flag below is given.
// Input: a CSV with columns  id,rate[,note]  (the proposal written by scripts/auditTransportPaymentRatesReadonly.ts --csv gives id and proposedRate; the owner
// keeps the rows approved and may add a note — required whenever the rate is not the single rate the Finance history shows).
//   npx tsx scripts/correctTransportPaymentRates.ts --csv=file.csv                         dry run: every row checked, nothing written, prints the confirmation code
//   npx tsx scripts/correctTransportPaymentRates.ts --csv=file.csv --apply --confirm=<code> --reason="owner approval <who/when>"
//   add --revert (same csv, same flags) to put exactly those rows back to "no rate".
// Writes only: a rate where none exists, the same rate on the linked branch-paid charge expense, and one audit-log line per payment. In one transaction.
// Local test database only unless ALLOW_NON_LOCAL=1 — which needs the owner's explicit approval first.
import "./ensureServerOnlyStub";
import { readFileSync } from "node:fs";
import { prisma } from "../lib/db";
import { getConfiguredTimezone } from "../lib/timezone";
import { planCorrections, applyCorrections, confirmationCode, type CorrectionInput } from "../lib/transportRateCorrection";

const flag = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
const has = (n: string) => process.argv.includes(`--${n}`);

function parseCsv(text: string): CorrectionInput[] {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/).filter((l) => l.trim());
  const cells = (l: string) => [...l.matchAll(/("(?:[^"]|"")*"|[^,]*)(,|$)/g)].map((m) => m[1].replace(/^"|"$/g, "").replace(/""/g, '"')).slice(0, -1);
  const head = cells(lines[0]).map((h) => h.trim());
  const col = (n: string[]) => head.findIndex((h) => n.includes(h));
  const [i, r, n] = [col(["id"]), col(["rate", "approvedRate", "proposedRate"]), col(["note", "approvalNote"])];
  if (i < 0 || r < 0) throw new Error("The CSV needs the columns id and rate (or proposedRate).");
  return lines.slice(1).map(cells).filter((c) => c[r]?.trim()).map((c) => ({ id: c[i], rate: Number(c[r]), note: n >= 0 ? c[n] : "" }));
}

async function main() {
  const url = process.env.DATABASE_URL ?? "";
  if (process.env.ALLOW_NON_LOCAL !== "1" && !(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) { console.error("Refusing: DATABASE_URL is not a local test database."); process.exit(2); }
  const file = flag("csv"); if (!file) { console.error("Give --csv=<file>"); process.exit(2); }
  const revert = has("revert");
  const plans = await planCorrections(prisma, parseCsv(readFileSync(file, "utf8")), await getConfiguredTimezone(), revert);
  console.table(plans.map((p) => ({ payment: p.ref, branch: p.branch ?? "—", funded: p.branchFunded ? "branch" : "company", amount: `${p.amount} ${p.currency}`, date: p.date, savedRate: p.currentRate ?? "none", rate: p.rate, [`${revert ? "removes" : "adds"} ${p.equivalent.currency}`]: p.equivalent.amount, evidence: p.evidence.finding, charge: p.chargeExpense ? `EXP rate ${p.chargeExpense.currentRate ?? "none"}` : "—", problem: p.problem ?? "ok" })));
  const code = confirmationCode(plans, revert);
  const bad = plans.filter((p) => p.problem);
  console.log(`${plans.length} row(s), ${bad.length} with a problem. Confirmation code: ${code}`);
  if (!has("apply")) { console.log("DRY RUN: nothing was written."); return; }
  const reason = flag("reason"); if (!reason) { console.error("--apply needs --reason=\"owner approval ...\""); process.exit(2); }
  const done = await applyCorrections(prisma, plans, { revert, confirm: flag("confirm") ?? "", reason });
  console.log(`${revert ? "Reverted" : "Applied"}: ${done.payments} payment(s), ${done.expenses} charge expense(s). One audit-log entry per payment.`);
}
main().catch((e) => { console.error(String(e instanceof Error ? e.message : e)); process.exit(1); }).finally(() => prisma.$disconnect());
