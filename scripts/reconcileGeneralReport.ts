// READ-ONLY reconciliation: General Report Expenses / Transport vs the detailed reports vs an INDEPENDENT recomputation from the source rows.
// Only SELECTs (Prisma findMany/findFirst) and the app's own read functions — nothing is written. Works against whatever DATABASE_URL points at (local OR production) and says which.
// Usage (local or Render Shell):  npx tsx scripts/reconcileGeneralReport.ts        exit code 0 = everything reconciles, 1 = a difference was found, 2 = migration missing, 3 = deployment VERIFIED older (commit and/or missing valuation code), 4 = report layer could not be loaded (not proof of an old deployment)
import Module from "module";
import { prisma } from "../lib/db";
import { fmtDateInput, fmtUsdCell } from "../lib/format";
import { classifyDeployedCommit } from "../lib/deployVersion";
// Loaded AFTER the preflight below, so a deployment that is missing newer code produces a clear message instead of an import crash.
let getReportTable: typeof import("../lib/reports").getReportTable | null = null; let reportLayerError = "";
let parseReportMoney!: typeof import("../lib/reportCellSort").parseReportMoney;
let analyzeDriverOpeningBalances!: typeof import("../lib/driverOpeningAnalysis").analyzeDriverOpeningBalances;
const f = (n: number, d = 2) => n.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const rateOf = (own: number | null | undefined, src: number | null | undefined, fin: number | null) => { const ok = (x: number | null | undefined): x is number => !!x && x > 0 && Number.isFinite(x); return ok(own) ? { r: own, s: "transaction" } : ok(src) ? { r: src, s: "source" } : ok(fin) ? { r: fin, s: "FINANCE FALLBACK" } : { r: null, s: "NO RATE" }; };
const usdOfSub = (subtitle: string): number | null => { const m = /as on the Faraj General Report: (\(?\$[\d,.]+\)?)/.exec(subtitle); return m ? parseReportMoney(m[1]) : null; };

(async () => {
  const url = process.env.DATABASE_URL ?? ""; const m = /@([^/:]+)(?::\d+)?\/([^?]+)/.exec(url);
  console.log(`ENVIRONMENT: database "${m?.[2] ?? "?"}" on host "${m?.[1] ?? "?"}" ${/localhost|127\.0\.0\.1/.test(url) ? "(LOCAL)" : "(REMOTE — treat as production)"}   [credentials never printed]`);
  console.log(`Run at ${new Date().toISOString()}\n`);

  // ================= PREFLIGHT 1 — migrations (SELECT-only; nothing is run or changed)
  console.log("=== PREFLIGHT: migration status (read-only)");
  const REQUIRED = ["20261104090000_cash_historical_rates", "20261105090000_customer_sale_branch"]; let missingMigration = false;
  for (const name of REQUIRED) {
    let ok = false, why = "";
    try { const rows = await prisma.$queryRaw<{ finished_at: Date | null }[]>`SELECT finished_at FROM _prisma_migrations WHERE migration_name = ${name}`; ok = rows.length > 0 && rows[0].finished_at !== null; why = rows.length === 0 ? "not in the migration history" : rows[0].finished_at === null ? "started but NOT finished" : ""; } catch { why = "could not read _prisma_migrations"; }
    console.log(`  ${ok ? "✔ applied " : "✖ MISSING "} ${name}${why ? `  (${why})` : ""}`); if (!ok) missingMigration = true;
  }
  // and the columns those migrations add, probed with an ordinary SELECT (a missing column fails the query itself)
  for (const [label, probe] of [["DailyReport.exchangeRate", () => prisma.dailyReport.findFirst({ select: { exchangeRate: true } })], ["OpeningCashBalance.exchangeRate", () => prisma.openingCashBalance.findFirst({ select: { exchangeRate: true } })], ["CustomerSale.branchId", () => prisma.customerSale.findFirst({ select: { branchId: true } })]] as const) {
    try { await probe(); console.log(`  ✔ column present  ${label}`); } catch { console.log(`  ✖ column MISSING  ${label}`); missingMigration = true; }
  }
  if (missingMigration) { console.log("\n✖ STOPPED: a required migration is missing. Nothing else was read and nothing was changed. Apply the migrations through your normal release process, then re-run."); process.exit(2); }

  // ================= PREFLIGHT 2 — is the deployed code the version this script reconciles?
  console.log("\n=== PREFLIGHT: deployed code version");
  // Evidence 1 — deployment metadata: the deployed git commit (Render sets RENDER_GIT_COMMIT). Pure comparison with the known commit lists in lib/deployVersion.ts; needs no app code to load.
  const dv = classifyDeployedCommit(process.env.RENDER_GIT_COMMIT);
  console.log(`  deployment metadata : ${dv.verdict === "current" ? "✔ VERIFIED CURRENT" : dv.verdict === "older" ? "✖ VERIFIED OLDER" : dv.verdict === "unknown-commit" ? "? UNKNOWN COMMIT" : "? NO METADATA"} — ${dv.message}`);
  // Evidence 2 — the valuation functions themselves. These modules carry no `server-only` marker, so they load under plain tsx. A module that loads but LACKS the functions is proof of old code; a module that
  // fails to load for any other reason is an environment problem and proves nothing about the version.
  let fnState: "present" | "absent" | "unverifiable" = "unverifiable", fnWhy = "";
  try {
    const exp = await import("../lib/expenses"), trn = await import("../lib/transport"); await import("../lib/rateResolution");
    fnState = typeof exp.getExpenseEndingBalanceBreakdown === "function" && typeof trn.getTransportOutstandingHistorical === "function" ? "present" : "absent";
  } catch (e) { fnWhy = e instanceof Error ? e.message.split("\n")[0] : "import failed"; fnState = /Cannot find module '\.\.?\/(lib\/)?rateResolution'|rateResolution/.test(fnWhy) && /Cannot find module/.test(fnWhy) ? "absent" : "unverifiable"; }
  console.log(`  valuation functions : ${fnState === "present" ? "✔ present (getExpenseEndingBalanceBreakdown, getTransportOutstandingHistorical, rateResolution)" : fnState === "absent" ? "✖ ABSENT — the historical-rate valuation is not in the deployed code" : `? COULD NOT BE CHECKED (environment / module-resolution problem: ${fnWhy}) — this is NOT evidence of an old deployment`}`);
  const verdict = dv.verdict === "older" || fnState === "absent" ? "OLDER" : dv.verdict === "current" && fnState === "present" ? "CURRENT" : fnState === "present" ? "PRESENT" : "UNKNOWN";
  console.log(`  DEPLOYMENT VERIFICATION: ${verdict === "OLDER" ? "VERIFIED OLDER" : verdict === "CURRENT" ? "VERIFIED CURRENT (commit and code agree)" : verdict === "PRESENT" ? "valuation code PRESENT; deployed commit not established" : "UNKNOWN — version could not be established; the reconciliation below stands on its own and no conclusion about the deployment is drawn"}`);
  if (verdict === "OLDER") { console.log("  ✖ The production General Report is therefore NOT running the current valuation — that alone can explain a mismatch. Deploy the latest main, then re-run. Nothing was changed."); process.exit(3); }
  // (b) Load the report layer. lib/reports.ts reaches `import "server-only"` (via lib/permissions.ts), a marker only Next's bundler resolves — the package is NOT in production's node_modules. Answer that specifier with an
  // inert in-process module (what Next itself does); nothing is installed or written. A failure here is a LOADING problem, not evidence of an old deployment (exit 4).
  try {
    const M = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown }; const realLoad = M._load;
    M._load = function (this: unknown, request: string, ...rest: unknown[]) { return request === "server-only" ? {} : realLoad.call(this, request, ...rest); };
    ({ getReportTable } = await import("../lib/reports"));
    console.log("  ✔ the report layer loaded (the Next.js-only `server-only` marker was answered in-process; no file was written)\n");
  } catch (e) { reportLayerError = e instanceof Error ? e.message.split("\n")[0] : "import failed"; console.log(`  ⚠ COULD NOT LOAD THE REPORT LAYER outside Next.js (${reportLayerError}). This is a loading limitation of this shell, NOT proof the deployment is old — the valuation code above IS present. The General-Report-vs-Detailed table will be skipped; every independent recomputation below still runs.\n`); }
  ({ parseReportMoney } = await import("../lib/reportCellSort")); ({ analyzeDriverOpeningBalances } = await import("../lib/driverOpeningAnalysis"));
  const finRow = await prisma.exchangeRate.findFirst({ orderBy: { effectiveAt: "desc" } }); const fin = finRow && finRow.rate > 0 ? finRow.rate : null;
  console.log(`Active Finance rate (CDF per USD): ${fin ?? "NONE RECORDED — CDF with no saved rate cannot be converted"}${finRow ? `  (set ${fmtDateInput(finRow.effectiveAt)})` : ""}\n`);

  // ================= EXPENSES
  console.log("=== EXPENSES (all-time, approved only; opening balances + signed approved activity; settlement and Decrease subtract)");
  const openings = await prisma.expenseOpeningBalance.findMany({ include: { category: { select: { name: true } } } });
  const ex = await prisma.companyExpense.findMany({ where: { status: "approved" }, orderBy: { seq: "asc" } });
  const notApproved = await prisma.companyExpense.groupBy({ by: ["status"], where: { status: { not: "approved" } }, _count: true });
  let eCdf = 0, eUsd = 0, eEq = 0, eUnconv = 0; const eFallback: string[] = [], eNone: string[] = [];
  const bucket = { openUsd: 0, openCdf: 0, genUsd: 0, genCdf: 0, setUsd: 0, setCdf: 0 };
  for (const o of openings) { if (o.currency === "USD") { eUsd += o.amount; eEq += o.amount; bucket.openUsd += o.amount; } else { bucket.openCdf += o.amount; eCdf += o.amount; const r = rateOf(null, null, fin); if (r.r) { eEq += o.amount / r.r; eFallback.push(`opening ${o.category.name} ${f(o.amount, 0)} FC`); } else { eUnconv += o.amount; eNone.push(`opening ${o.category.name} ${f(o.amount, 0)} FC`); } } }
  for (const e of ex) {
    const eff = e.affectsBranchBalance || e.balanceEffect === "decrease" ? -e.amount : e.amount; const kind = e.affectsBranchBalance ? "set" : "gen";
    if (e.currency === "USD") { eUsd += eff; eEq += eff; bucket[`${kind}Usd` as "genUsd"] += eff; continue; }
    eCdf += eff; bucket[`${kind}Cdf` as "genCdf"] += eff; const r = rateOf(e.exchangeRate, null, fin);
    if (r.r) { eEq += eff / r.r; if (r.s !== "transaction") eFallback.push(`EXP-${e.seq} ${f(eff, 0)} FC`); } else { eUnconv += eff; eNone.push(`EXP-${e.seq} ${f(eff, 0)} FC`); }
  }
  console.log(`  opening balances      USD ${f(bucket.openUsd)}   CDF ${f(bucket.openCdf, 0)}`);
  console.log(`  general expenses      USD ${f(bucket.genUsd)}   CDF ${f(bucket.genCdf, 0)}   (approved, signed)`);
  console.log(`  expense settlements   USD ${f(bucket.setUsd)}   CDF ${f(bucket.setCdf, 0)}   (approved, subtract)`);
  console.log(`  ENDING BALANCE        USD ${f(eUsd)}   CDF ${f(eCdf, 0)}`);
  console.log(`  CDF valued at: ${ex.filter((e) => e.currency === "CDF").map((e) => `EXP-${e.seq}@${e.exchangeRate ?? "none"}`).join(", ") || "—"}`);
  console.log(`  valued at the Finance FALLBACK: ${eFallback.join("; ") || "none"}   |   NO RATE AT ALL (unconverted): ${eNone.join("; ") || "none"}`);
  console.log(`  excluded (not approved): ${notApproved.map((g) => `${g._count} ${g.status}`).join(", ") || "none"}`);
  console.log(`  FINAL OUTSTANDING (independent) USD equivalent: ${f(eEq)}   unconverted CDF: ${f(eUnconv, 0)}\n`);

  // ================= TRANSPORT
  console.log("=== TRANSPORT (all-time; approved sources; outstanding = obligations − APPROVED payments − APPROVED Other payments, + company opening)");
  const tr = await prisma.transport.findMany({ where: { OR: [{ dispatchId: null }, { dispatch: { status: "approved" } }] }, include: { payments: true, dispatch: { select: { exchangeRate: true } }, purchase: { select: { exchangeRate: true } } }, orderBy: { seq: "asc" } });
  const hiddenDispatch = await prisma.transport.count({ where: { dispatch: { status: { not: "approved" } } } });
  const copen = await prisma.transportOpeningBalance.findMany();
  const others = await prisma.driverPayment.findMany({ where: { status: "approved" } }); const pendingOthers = await prisma.driverPayment.count({ where: { status: { not: "approved" } } });
  let tUsd = 0, tCdf = 0, tEq = 0, tUnconv = 0; const tFallback: string[] = [], tNone: string[] = [], bySrc: Record<string, { n: number; usd: number; cdf: number }> = {};
  const addCdf = (amt: number, own: number | null | undefined, src: number | null | undefined, ref: string) => { if (amt === 0) return; tCdf += amt; const r = rateOf(own, src, fin); if (r.r) { tEq += amt / r.r; if (r.s === "FINANCE FALLBACK") tFallback.push(`${ref} ${f(amt, 0)} FC`); } else { tUnconv += amt; tNone.push(`${ref} ${f(amt, 0)} FC`); } };
  for (const o of copen) { if (o.currency === "USD") { tUsd += o.amount; tEq += o.amount; } else addCdf(o.amount, null, null, "company opening"); }
  let paidUsdTotal = 0, paidCdfTotal = 0, pendingPayments = 0;
  for (const t of tr) {
    const paid = t.payments.filter((p) => p.status === "approved").reduce((a, p) => a + p.amount, 0); pendingPayments += t.payments.filter((p) => p.status !== "approved").length;
    const out = t.amount - paid; const key = `${t.dispatchId ? "dispatch" : t.purchaseId ? "purchase" : "unlinked"} ${t.currency}`; const b = (bySrc[key] ??= { n: 0, usd: 0, cdf: 0 }); b.n++;
    if (t.currency === "USD") { paidUsdTotal += paid; b.usd += out; tUsd += out; tEq += out; } else { paidCdfTotal += paid; b.cdf += out; addCdf(out, null, t.dispatch ? t.dispatch.exchangeRate : t.purchase ? t.purchase.exchangeRate : null, `TR-${1000 + t.seq}`); }
  }
  let otherUsd = 0, otherCdf = 0;
  for (const p of others) { const amt = p.appliedToOutstanding + p.excessOwed; if (p.currency === "USD") { otherUsd += amt; tUsd -= amt; tEq -= amt; } else { otherCdf += amt; addCdf(-amt, null, null, "Other payment"); } }
  for (const [k, v] of Object.entries(bySrc)) console.log(`  obligations (outstanding) ${k.padEnd(16)} ${String(v.n).padStart(3)} rows   USD ${f(v.usd)}   CDF ${f(v.cdf, 0)}`);
  console.log(`  company opening       ${copen.map((o) => `${o.currency} ${f(o.amount, 0)}`).join(" · ") || "none"}`);
  console.log(`  approved payments     USD ${f(paidUsdTotal)}   CDF ${f(paidCdfTotal, 0)}   (a payment is always in its obligation's currency — no cross-currency allocation exists)`);
  console.log(`  approved Other        USD ${f(otherUsd)}   CDF ${f(otherCdf, 0)}   (deducted in full)`);
  console.log(`  OUTSTANDING           USD ${f(tUsd)}   CDF ${f(tCdf, 0)}`);
  console.log(`  valued at the Finance FALLBACK: ${tFallback.join("; ") || "none"}   |   NO RATE AT ALL (unconverted): ${tNone.join("; ") || "none"}`);
  console.log(`  excluded: ${pendingPayments} pending/unapproved payment(s), ${pendingOthers} unapproved Other payment(s), ${hiddenDispatch} obligation(s) of unapproved dispatches`);
  console.log(`  FINAL OUTSTANDING (independent) USD equivalent: ${f(tEq)}   unconverted CDF: ${f(tUnconv, 0)}\n`);

  // ================= DRIVER OPENING BALANCES (analysis only — NOT included in any figure above)
  const an = await analyzeDriverOpeningBalances();
  console.log("=== DRIVER OPENING BALANCES (DriverOpeningBalance) — shown on the Drivers List, NOT in the Transport Report or General Report today. Analysis only; nothing is changed.");
  if (an.rows.length === 0) console.log("  none recorded — they cannot explain any difference.\n");
  else {
    for (const r of an.rows) {
      console.log(`  ${r.driverName} (${r.driverNo || "no no."})  CDF ${f(r.amountCdf, 0)} · USD ${f(r.amountUsd)}  effective ${r.effectiveDate}  recorded ${r.recordedAt.slice(0, 16).replace("T", " ")} by ${r.recordedBy}${r.notes ? `  note: "${r.notes}"` : ""}`);
      console.log(`      obligations dated before it: ${r.obligationsBefore.count} (CDF ${f(r.obligationsBefore.cdf, 0)} · USD ${f(r.obligationsBefore.usd)})   Other payments before it: ${r.otherPaymentsBefore.count}   → ${r.status === "likely-eligible" ? "LIKELY ELIGIBLE (nothing else could already contain it)" : "NEEDS REVIEW"}`);
      for (const why of r.reasons) console.log(`        - ${why}`);
    }
    console.log(`  company-wide Transport Opening Balance: CDF ${f(an.companyOpening.cdf, 0)} · USD ${f(an.companyOpening.usd)}   |   outstanding of obligations with NO driver (purchase-sourced / unlinked): CDF ${f(an.unattributed.cdf, 0)} · USD ${f(an.unattributed.usd)}`);
    console.log("\n  Driver opening balance analysis                       CDF            USD");
    console.log(`    Total driver openings                      ${f(an.totals.cdf, 0).padStart(14)} ${f(an.totals.usd).padStart(14)}`);
    console.log(`    Possibly represented elsewhere (needs review) ${f(an.totals.reviewCdf, 0).padStart(11)} ${f(an.totals.reviewUsd).padStart(14)}`);
    console.log(`    Eligible additional liability/credit        ${f(an.totals.eligibleCdf, 0).padStart(13)} ${f(an.totals.eligibleUsd).padStart(14)}`);
    console.log(`  Current Transport outstanding (Report = General)    CDF ${f(an.current.outstanding.CDF, 0)} · USD ${f(an.current.outstanding.USD)}   → ${f(an.current.usdEquivalent)} USD equivalent`);
    console.log(`  PROPOSED adjusted outstanding (eligible only)      CDF ${f(an.proposed.outstanding.CDF, 0)} · USD ${f(an.proposed.outstanding.USD)}   → ${f(an.proposed.usdEquivalent)} USD equivalent   (change ${f(an.proposed.usdEquivalent - an.current.usdEquivalent)}; the CDF part valued at ${an.financeRate ? `the Finance rate ${an.financeRate} (no source rate exists for an opening)` : "NO RATE — left unconverted"})`);
    console.log(`  Upper bound if EVERY driver opening were included  → ${f(an.proposed.upperBoundUsdEquivalent)} USD equivalent   |  unconverted CDF after the proposal: ${f(an.proposed.unconvertedCdf, 0)}`);
    console.log("  (Eligibility is a classification for REVIEW, not a decision. Nothing above is applied to any report.)\n");
  }

  // ================= DUPLICATE / MISSING RECORD CHECKS (read-only)
  console.log("=== DUPLICATE / MISSING RECORD CHECKS");
  const lineAlloc = await prisma.transport.groupBy({ by: ["dispatchId", "purchaseId"], where: { lineAllocated: true }, _count: true }); const dupAlloc = lineAlloc.filter((g) => g._count > 1);
  const pays = await prisma.transportPayment.findMany({ select: { transportId: true, amount: true, date: true, createdAt: true, status: true }, orderBy: { createdAt: "asc" } });
  const seen = new Map<string, number>(); let dupPay = 0; for (const p of pays) { const k = `${p.transportId}|${p.amount}|${fmtDateInput(p.date)}|${Math.floor(p.createdAt.getTime() / 120_000)}`; seen.set(k, (seen.get(k) ?? 0) + 1); }
  for (const n of seen.values()) if (n > 1) dupPay += n - 1;
  const expDup = new Map<string, string[]>(); for (const e of ex) { const k = `${e.categoryId}|${fmtDateInput(e.date)}|${e.amount}|${e.currency}|${e.description}|${e.affectsBranchBalance}`; expDup.set(k, [...(expDup.get(k) ?? []), `EXP-${e.seq}`]); }
  const dupExpGroups = [...expDup.values()].filter((l) => l.length > 1); const dupExp = dupExpGroups.length;
  const overpaid = tr.filter((t) => t.amount - t.payments.filter((p) => p.status === "approved").reduce((a, p) => a + p.amount, 0) < 0);
  console.log(`  sources with MORE THAN ONE line-allocated obligation: ${dupAlloc.length}   | near-simultaneous identical transport payments (possible double entry): ${dupPay}   | identical approved expenses (same category/date/amount/currency/description): ${dupExp}${dupExp ? ` (${dupExpGroups.map((l) => l.join(" = ")).join("; ")} — review, may be legitimate repeats)` : ""}`);
  console.log(`  unlinked obligations (source deleted): ${tr.filter((t) => !t.dispatchId && !t.purchaseId).length}   | obligations paid beyond their amount (driver credit): ${overpaid.length}${overpaid.length ? ` (${overpaid.map((t) => `TR-${1000 + t.seq}`).join(", ")})` : ""}\n`);

  // ================= DATE SCOPE
  const cutoff = new Date(); cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 3); const today = new Date();
  const oldExp = await prisma.companyExpense.count({ where: { status: "approved", date: { lt: cutoff } } }), futExp = await prisma.companyExpense.count({ where: { status: "approved", date: { gt: today } } });
  const oldTr = await prisma.transport.count({ where: { date: { lt: cutoff } } });
  console.log(`=== DATE SCOPE  General Report = ALL TIME up to today. Detailed Expense Report ending balance rolls forward (window-independent). Detailed Transport Report lists only its default 3-year window (from ${fmtDateInput(cutoff)}).`);
  console.log(`  approved expenses older than 3 years: ${oldExp}  | dated after today (not in the balance yet): ${futExp}  | transport obligations older than the Transport Report window: ${oldTr}${oldTr ? "  ← these ARE in the General Report but NOT in the default Transport Report total" : ""}\n`);

  // ================= COMPARISON (app functions)
  if (!getReportTable) {
    console.log("=== RECONCILIATION (USD equivalent) — General Report vs Detailed Report SKIPPED: the report layer could not be loaded in this shell.");
    console.log(`  Independent recomputation from the source rows — Expenses ${f(eEq)} | Transport ${f(tEq)} (compare these with View → General Report in the app).`);
    console.log("  Exit 4 = comparison not performed (a loading limitation, not a finding).");
    process.exit(4);
  }
  const general = await getReportTable("general", {});
  const gExp = parseReportMoney(general.rows.find((r) => r[0] === "Expenses")![1] as string)!, gTr = parseReportMoney(general.rows.find((r) => r[0] === "Transport")![1] as string)!;
  const dExpT = await getReportTable("company-expense", {}), dTrT = await getReportTable("transport", {});
  const dExp = usdOfSub(dExpT.subtitle ?? ""), dTr = usdOfSub(dTrT.subtitle ?? "");
  const row = (name: string, detailed: number | null, gen: number, indep: number) => `${name.padEnd(28)} ${(detailed === null ? "n/a" : f(detailed)).padStart(14)} ${f(gen).padStart(14)} ${(detailed === null ? "n/a" : f(gen - detailed + 0)).padStart(12)} ${f(indep).padStart(16)} ${f(Math.abs(gen - indep) < 0.005 ? 0 : gen - indep).padStart(12)}`;
  console.log("=== RECONCILIATION (USD equivalent)");
  console.log(`${"".padEnd(28)} ${"Detailed Report".padStart(14)} ${"General Report".padStart(14)} ${"Difference".padStart(12)} ${"Independent".padStart(16)} ${"Gen − Indep".padStart(12)}`);
  console.log(row("Expenses", dExp, gExp, eEq)); console.log(row("Transport", dTr, gTr, tEq));
  console.log(`\nDetailed Expense Report ending balance (native): ${String(dExpT.totals![5])}   |   Detailed Transport Report Outstanding: USD ${dTrT.totals![dTrT.columns.indexOf("Outstanding USD")]} · CDF ${dTrT.totals![dTrT.columns.indexOf("Outstanding CDF")]}`);
  const rows = general.rows.map((r) => parseReportMoney(r[1] as string)!); const sum = Math.round(rows.reduce((a, b) => a + b, 0) * 100) / 100;
  console.log(`Variance shown ${general.totals![1]} | sum of the displayed rows ${fmtUsdCell(sum)}`);
  const bad = [dExp === null ? 0 : Math.abs(gExp - dExp), Math.abs(gExp - eEq), dTr === null ? 0 : Math.abs(gTr - dTr), Math.abs(gTr - tEq), Math.abs(parseReportMoney(general.totals![1] as string)! - sum)].some((d) => d > 0.005);
  console.log(bad ? "\n✖ DIFFERENCE FOUND — see the rows above; nothing was changed." : "\n✔ Everything reconciles to the cent.");
  process.exit(bad ? 1 : 0);
})();
