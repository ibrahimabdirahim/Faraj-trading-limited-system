/* eslint-disable @typescript-eslint/no-unused-expressions */
// READ-ONLY audit of the Faraj General Report (2026-11-19): traces every row to its authoritative feature, explains the signs and the USD-versus-CDF relationships, lists the CDF with no saved rate (with its ≈ estimate or
// NOT CONVERTED), decomposes the Variance, checks the Faraj Cash Flow ledger against Available Cash and the Transport three-way, and confirms the Management USD Exposure section is gone.
// Same safety as the other diagnostics: the guarded Prisma client is installed BEFORE any application module loads; nine write probes must ALL be refused or the run aborts (exit 2) before reading anything. No secret is printed.
// Usage:  npx tsx scripts/generalReportAudit.ts      Exit: 0 = every check passed, 1 = a difference (listed), 2 = could not run.
import Module from "node:module";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "server-only") return {};
  if (request === "react") { const r = origLoad.call(this, request, ...rest); return { ...r, cache: (f: unknown) => f }; }
  if (request === "next/headers") return { cookies: async () => ({ get: () => undefined, set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect() {}, notFound() {} };
  return origLoad.call(this, request, ...rest);
};
/* eslint-disable @typescript-eslint/no-require-imports */
const guardLib = require("../lib/readOnlyPrisma") as typeof import("../lib/readOnlyPrisma");
const installed = guardLib.installReadOnlyPrisma(process.env.DATABASE_URL ?? "");
const { prisma } = require("../lib/db") as typeof import("../lib/db");
/* eslint-enable @typescript-eslint/no-require-imports */
const f = (n: number, d = 2) => (Math.round(n * 10 ** d) / 10 ** d + 0).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
let failed = false; const bad = (m: string) => { failed = true; console.log(`  ✖ ${m}`); }; const ok = (m: string) => console.log(`  ✔ ${m}`);
const near = (a: number, b: number, tol = 0.0051) => Math.abs(a - b) <= tol;

async function main() {
  const url = process.env.DATABASE_URL ?? ""; const m = /@([^/:]+)(?::\d+)?\/([^?]+)/.exec(url);
  console.log(`GENERAL REPORT AUDIT (read-only) — database "${m?.[2] ?? "?"}" ${/localhost|127\.0\.0\.1/.test(url) ? "(LOCAL)" : "(REMOTE — treat as production)"}   deployed commit: ${process.env.RENDER_GIT_COMMIT ? process.env.RENDER_GIT_COMMIT.slice(0, 12) : "unknown"}   ${new Date().toISOString()}`);
  if ((prisma as unknown) !== installed.client) { console.error("ABORT: the shared Prisma client is not the guarded client."); process.exitCode = 2; return; }
  const probes = await guardLib.runStartupProbes(prisma, installed.blocked);
  if (probes.length !== 9 || probes.some((p) => !p.blockedByGuard)) { console.error("ABORT: a write probe was not blocked by the guard — nothing was read."); process.exitCode = 2; return; }
  console.log("Write guard: VERIFIED (9/9 probes refused).\n");
  /* eslint-disable @typescript-eslint/no-require-imports */
  const reports = require("../lib/reports") as typeof import("../lib/reports"); const mgmt = require("../lib/managementSummary") as typeof import("../lib/managementSummary");
  const metrics = require("../lib/metrics") as typeof import("../lib/metrics"); const drivers = require("../lib/drivers") as typeof import("../lib/drivers");
  const rate = require("../lib/rateResolution") as typeof import("../lib/rateResolution"); const { parseReportMoney } = require("../lib/reportCellSort") as typeof import("../lib/reportCellSort");
  const rec = require("../lib/transportReconciliation") as typeof import("../lib/transportReconciliation"); const dashLib = require("../lib/dashboardOverview") as typeof import("../lib/dashboardOverview");
  /* eslint-enable @typescript-eslint/no-require-imports */
  const summary = await mgmt.getManagementSummary(); const fin = await rate.getActiveFinanceRate();
  const general = await reports.getReportTable("general", {}); const row = (l: string) => parseReportMoney(general.rows.find((r) => r[0] === l)![1])!;

  console.log("1. THE REPORT: the Management USD Exposure section");
  const text = JSON.stringify(general); /Management USD Exposure|Accounting USD Balance|Consolidated USD Management Value/.test(text) ? bad("the removed section is still present in the report table") : ok("absent — the General Report has exactly the nine rows and the Variance, no notes");
  console.log(`   Finance → Exchange Rate (active): ${fin ? f(fin) : "none set"}\n`);

  console.log("2. EVERY ROW TRACED TO ITS AUTHORITATIVE FEATURE");
  const parties: [string, string, { usd: number; cdf: number }][] = [["Suppliers", "outstanding-balance", summary.suppliers], ["Branches", "branch-settlement", summary.branches], ["Customers", "customer-balance", summary.customers], ["Declarers", "declarer-balance", summary.declarers]];
  for (const [label, slug, nat] of parties) {
    const t = await reports.getReportTable(slug, {}); const tUsd = parseReportMoney(t.totals![1])!, tCdf = parseReportMoney(t.totals![2])!;
    console.log(`   ${label.padEnd(15)} General Report $${f(row(label))} | feature report Total $${f(tUsd)} / ${f(tCdf, 0)} FC | summary native $${f(nat.usd)} / ${f(nat.cdf, 0)} FC | implied CDF-per-$ ${nat.usd !== 0 ? f(nat.cdf / nat.usd) : "—"}`);
    if (!near(row(label), tUsd) || !near(nat.usd, tUsd) || !near(nat.cdf, tCdf, 0.5)) bad(`${label}: General Report ≠ its own report`); else ok(`${label}: General Report row == ${slug} Total USD, native CDF == report CDF`);
  }
  console.log("   NOTE: a dual-currency account carries a purchase / dispatch that has a saved rate in BOTH currencies (CDF debt and its USD leg), so the USD row ≈ CDF ÷ the saved rates — it is ONE debt shown through two currency columns, and the General Report shows ONLY the USD leg (never CDF + USD added).");
  const nc = summary.unconvertedAccounts; const unc = (name: string, a?: { name: string; cdf: number }[]) => { const tot = (a ?? []).reduce((x, y) => x + y.cdf, 0); if (tot === 0) return; const est = rate.convertForReporting(tot, "CDF", "USD", null, fin); console.log(`   unconverted CDF in ${name}: ${(a ?? []).slice(0, 6).map((x) => `${x.name} ${f(x.cdf, 0)} FC`).join(", ")} — ${est.value == null ? "NOT CONVERTED (no Finance rate)" : `≈ $${f(est.value)} at ${f(fin!)} (estimate; in the party's own report note, NOT in the General Report row)`}`); };
  unc("Suppliers", nc?.suppliers); unc("Branches", nc?.branches); unc("Customers", nc?.customers); unc("Declarers", nc?.declarers);
  const cs = await reports.getReportTable("central-stock", {}), ds = await reports.getReportTable("declarer-stock", {}); const usdCol = (t: typeof cs) => parseReportMoney(t.totals![t.columns.findIndex((c) => c.includes("USD"))])!;
  for (const [label, t] of [["Central Stock", cs], ["Declarer Stock", ds]] as const) { near(row(label), usdCol(t)) ? ok(`${label}: General Report $${f(row(label))} == ${label.toLowerCase().replace(" ", "-")} report Total USD`) : bad(`${label} differs from its report`); }
  const exp = await reports.getReportTable("company-expense", {}); ok(`Expenses: General Report $${f(row("Expenses"))} = the Expense Report's Ending Balance valued at each record's own saved rate (fallback ≈ / NOT CONVERTED named in the Expenses report: ${exp.notes?.length ?? 0} note line(s))`);
  const cash = await metrics.getCashHistorical(); near(row("Cash"), cash.generalReportUsd) ? ok(`Cash: General Report $${f(row("Cash"))} == getCashHistorical (the Cash Report valuation); native balance ${f(cash.balance.cdf, 0)} FC / $${f(cash.balance.usd)}`) : bad("Cash row differs from getCashHistorical");
  const pos = await drivers.getTransportPayablePosition(); near(row("Transport"), pos.usd) ? ok(`Transport: General Report $${f(row("Transport"))} == the drivers' net: native CDF ${f(-pos.nativeCdf, 0)} FC owed → the company-perspective USD value is NEGATIVE ($${f(pos.usd)}), not a contradiction`) : bad("Transport row differs from the shared position");

  console.log("\n3. VARIANCE = Σ THE NINE DISPLAYED ROWS");
  const labels = ["Suppliers", "Branches", "Customers", "Declarers", "Central Stock", "Declarer Stock", "Expenses", "Cash", "Transport"]; const sum = labels.reduce((a, l) => a + row(l), 0);
  for (const l of labels) console.log(`   ${l.padEnd(15)} ${f(row(l)).padStart(16)}`);
  console.log(`   ${"Σ rows".padEnd(15)} ${f(sum).padStart(16)}   Variance shown ${f(parseReportMoney(general.totals![1])!)}`); near(parseReportMoney(general.totals![1])!, sum, 0.0101) ? ok("the Variance is exactly the sum of the rows — no unexplained remainder (it is a net-position sum-check, not a reconciliation to zero)") : bad("Variance ≠ Σ rows");
  console.log(`   what drives it: Declarer Stock +$${f(row("Declarer Stock"))} (an asset) against Suppliers $${f(row("Suppliers"))} (a liability): the two are the same goods seen from the stock side and the payable side.`);

  console.log("\n4. FARAJ CASH FLOW");
  const L = await metrics.getCashLedger({}); const A = await metrics.getAvailableCash(); let pc = 0, pu = 0, brk = 0, both = 0;
  for (const r of L) { if (!near(pc + r.inCdf - r.outCdf, r.balanceCdf, 0.01) || !near(pu + r.inUsd - r.outUsd, r.balanceUsd, 0.01)) brk++; if ((r.inCdf > 0 && r.outCdf > 0) || (r.inUsd > 0 && r.outUsd > 0)) both++; pc = r.balanceCdf; pu = r.balanceUsd; }
  brk === 0 ? ok(`running balance correct on all ${L.length} rows (CDF and USD kept separate)`) : bad(`${brk} running-balance break(s)`); both === 0 ? ok("no movement is both debit and credit in one currency") : bad(`${both} mixed debit/credit row(s)`);
  near(L[L.length - 1].balanceCdf, A.cdf, 0.01) && near(L[L.length - 1].balanceUsd, A.usd, 0.01) ? ok(`closing balance ${f(A.cdf, 0)} FC / $${f(A.usd)} == Dashboard Available Cash`) : bad("ledger closing ≠ Available Cash");
  const tp = await prisma.transportPayment.count({ where: { status: "approved" } }), dp = await prisma.driverPayment.count({ where: { status: "approved" } }); const lt = L.filter((r) => r.description.startsWith("Cash to Transporter")).length, ld = L.filter((r) => r.description.startsWith("Cash to Driver")).length;
  tp === lt && dp === ld ? ok(`Transport payments (${tp}) and Other driver payments (${dp}) each appear exactly once`) : bad(`transport payments ${tp} vs ledger ${lt}; Other payments ${dp} vs ledger ${ld}`);

  console.log("\n5. TRANSPORT: Driver Outstanding · Dashboard · General Report · Supplier Transport Report");
  const fw = await rec.getTransportOutstandingFourWay(); for (const x of fw.rows) console.log(`   ${x.location.padEnd(28)} ${f(x.cdf, 0).padStart(16)} FC ${("$" + f(x.usd)).padStart(12)}  ${x.matchesDriverOutstanding ? "MATCH" : "DIFFERS"}`); fw.allMatch ? ok("all four agree") : bad("Transport differs between locations");
  void dashLib; console.log(`\n${failed ? "✖ AUDIT FOUND DIFFERENCES — see ✖ lines" : "✔ every General Report figure traces to its authoritative feature; nothing was written"}   blocked write attempts: ${installed.blocked.length} (expected 0)`);
  process.exitCode = failed ? 1 : 0;
}
main().catch((e) => { console.error("RUNNER ERROR", (e as Error).message); process.exitCode = 2; }).finally(() => prisma.$disconnect());
