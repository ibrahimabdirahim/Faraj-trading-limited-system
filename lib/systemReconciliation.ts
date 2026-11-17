// SYSTEM-WIDE RECONCILIATION (read-only). The SAME business metric read from every place Faraj OS shows it — Dashboard, main module loader, individual detail / statement / export views, Reports and the
// General Report summary — compared per currency. Used by scripts/systemReconciliationAudit.ts (human-readable, any database) and tests/systemReconciliation.test.ts (regression guard), so the audit and the
// guard can never drift apart. Only values with the same metric, currency, date, scope and valuation convention are compared; documented intentional differences are NOT compared here. It never writes.
import "server-only";
import { getDashboardOverview } from "./dashboardOverview";
import { getSuppliersWithBalances, getBranchesWithGoodsBalances, getAvailableCash, getApprovedCompanyExpensesTotal, sumBalances } from "./metrics";
import { getCustomersWithBalances } from "./customers";
import { getDeclarersWithBalances, getDeclarerStockByDeclarer } from "./declarers";
import { getCentralBranch, getWarehouseStockRowsForWarehouses, getBranchStockRowsForBranches } from "./distribution";
import { getManagementSummary, getGeneralReportUsd } from "./managementSummary";
import { getReportTable } from "./reports";
import { getTransportPayablePosition } from "./drivers";
import { getCompanyExpenseBreakdown, getExpenseManagementDashboardSummary } from "./expenses";
import { getSupplierStatement, getBranchStatement, getCustomerStatement, getDeclarerStatement } from "./statementBuilders";
import { centralTotal } from "./centralStockDisplay";
import { buildDeclarerStockExport, buildCentralStockExport } from "./inventoryExport";

export type ReconCell = number | null;
export type ReconRow = { metric: string; cur: "USD" | "CDF"; dashboard: ReconCell; module: ReconCell; detail: ReconCell; report: ReconCell; summary: ReconCell; ok: boolean; note?: string };

// A report cell: a number, or a formatted "($1,234.56)" / "(7,137,500 FC)" string, or "—" (not valued).
export const reconNumber = (v: unknown): number | null => {
  if (typeof v === "number") return v; if (typeof v !== "string" || !/\d/.test(v)) return null;
  const t = v.trim(); const neg = /^\(.*\)$/.test(t) || /^-/.test(t); const n = Number(t.replace(/[^0-9.]/g, "")); return Number.isFinite(n) ? (neg ? -n : n) : null;
};
const tol = (cur: string) => (cur === "USD" ? 0.01 : 1);
const totalsCell = (t: { columns: string[]; totals?: (string | number)[] | undefined }, re: RegExp): ReconCell => { const i = t.columns.findIndex((c) => re.test(c)); return i >= 0 && t.totals ? reconNumber(t.totals[i]) : null; };

export async function buildReconciliationMatrix(): Promise<ReconRow[]> {
  const lines: ReconRow[] = [];
  const row = (metric: string, cur: "USD" | "CDF", s: Partial<Pick<ReconRow, "dashboard" | "module" | "detail" | "report" | "summary">>, note?: string) => {
    const vals = Object.values(s).filter((v): v is number => typeof v === "number"); const ref = vals[0] ?? 0;
    lines.push({ metric, cur, dashboard: s.dashboard ?? null, module: s.module ?? null, detail: s.detail ?? null, report: s.report ?? null, summary: s.summary ?? null, ok: vals.every((v) => Math.abs(v - ref) <= tol(cur)), note });
  };
  const o = await getDashboardOverview(); const summary = await getManagementSummary(); const far = new Date(Date.now() + 86_400_000); const ancient = new Date("2000-01-01T00:00:00.000Z");

  // ---- account balances: dashboard / loader / statements (detail) / report / General Report summary
  const entity = async (name: string, dash: { cdf: number; usd: number }, mod: { cdf: number; usd: number }, ids: string[], stmt: (id: string) => Promise<{ statements: { currency: string; closingBalance: number }[] } | null>, slug: string, sum: { cdf: number; usd: number }) => {
    const det = { CDF: 0, USD: 0 }; let missing = 0;
    for (const id of ids) { const s = await stmt(id); if (!s) { missing++; continue; } for (const st of s.statements) det[st.currency === "USD" ? "USD" : "CDF"] += st.closingBalance; }
    const rep = await getReportTable(slug, {});
    for (const cur of ["USD", "CDF"] as const) row(`${name} outstanding`, cur, { dashboard: cur === "USD" ? dash.usd : dash.cdf, module: cur === "USD" ? mod.usd : mod.cdf, detail: det[cur], report: totalsCell(rep, new RegExp(cur, "i")), summary: cur === "USD" ? sum.usd : sum.cdf }, missing ? `${missing} statement(s) unavailable` : undefined);
  };
  const sup = await getSuppliersWithBalances(); await entity("Supplier", o.suppliers, sumBalances(sup), sup.map((s) => s.id), (id) => getSupplierStatement({ supplierId: id, from: ancient, to: far }), "outstanding-balance", summary.suppliers);
  const br = await getBranchesWithGoodsBalances(); await entity("Branch", o.branches, sumBalances(br), br.map((b) => b.id), (id) => getBranchStatement({ branchId: id, from: ancient, to: far }), "branch-settlement", summary.branches);
  const cu = await getCustomersWithBalances(); await entity("Customer", o.customers, sumBalances(cu), cu.map((c) => c.id), (id) => getCustomerStatement({ customerId: id, from: ancient, to: far }), "customer-balance", summary.customers);
  const de = await getDeclarersWithBalances(); await entity("Declarer (financial)", o.declarers, sumBalances(de), de.map((d) => d.id), (id) => getDeclarerStatement({ declarerId: id, from: ancient, to: far }), "declarer-balance", summary.declarers);

  // ---- cash (current position)
  const avail = await getAvailableCash(); const cashRep = await getReportTable("cash", {});
  row("Available Cash (cash at hand)", "USD", { dashboard: o.cash.usd, module: avail.usd, report: totalsCell(cashRep, /^Balance USD/), summary: summary.cash.usd });
  row("Available Cash (cash at hand)", "CDF", { dashboard: o.cash.cdf, module: avail.cdf, report: totalsCell(cashRep, /^Balance CDF/), summary: summary.cash.cdf });

  // ---- expenses: all approved company expenses, all-time, gross (the Dashboard's Total Expenses card with an all-time range, the Expenses page KPI, the loader and the summary). The Expense REPORT's
  // Ending Balance (net of settlements and openings) and the General Report's USD valuation of it are different, documented measures and are intentionally not compared here.
  const everything = { from: new Date("2000-01-01T00:00:00.000Z"), to: new Date("2100-01-01T00:00:00.000Z") };
  const exBreak = await getCompanyExpenseBreakdown(everything.from, everything.to); const exTotal = await getApprovedCompanyExpensesTotal(); const exPage = await getExpenseManagementDashboardSummary();
  row("Total Expenses (approved, all-time, gross)", "USD", { dashboard: exBreak.totalUsd, module: exTotal.usd, detail: exPage.allTimeUsd, summary: summary.expenses.usd });
  row("Total Expenses (approved, all-time, gross)", "CDF", { dashboard: exBreak.totalCdf, module: exTotal.cdf, detail: exPage.allTimeCdf, summary: summary.expenses.cdf });

  // ---- transport: the Faraj General Report's rule (sum of every driver's final balance), company perspective (owed negative). The Transport REPORT lists every approved-source obligation + the company opening balance
  // (a wider, documented basis) and is intentionally not compared here.
  const pos = await getTransportPayablePosition(); const general = await getGeneralReportUsd(summary);
  row("Transport Payable USD value (General Report basis)", "USD", { dashboard: o.transport.usdEquivalent, module: pos.usd, summary: general.transport });
  row("Transport Payable native (drivers' sum)", "CDF", { dashboard: o.transport.cdf, module: pos.nativeCdf, summary: summary.transport.cdf });
  row("Transport Payable native (drivers' sum)", "USD", { dashboard: o.transport.usd, module: pos.nativeUsd, summary: summary.transport.usd });

  // ---- Financial Position (USD): the Dashboard's consolidated USD rows vs the General Report's own USD rows (same valuation: saved rate → Finance fallback → unconverted)
  const fpRow = (k: string) => o.financialPosition.rows.find((r) => r.key === k)?.usd ?? 0;
  row("Financial Position — Cash (USD)", "USD", { dashboard: fpRow("cash"), summary: general.cash });
  // Four DIFFERENT measures per party, never forced equal: (1) actual saved-rate ACCOUNTING USD (module = detailed report = General Report row — compared above), (2) the UNCONVERTED native CDF (no saved rate),
  // (3) the ≈ ESTIMATED USD at the active Finance rate, (4) the CONSOLIDATED USD management value = (1) + (3). The General Report's management view and the Dashboard Financial Position must agree on (2)–(4).
  const fpRowOf = (k: string) => o.financialPosition.rows.find((r) => r.key === k)!;
  for (const [k, label] of [["suppliers", "Supplier"], ["branches", "Branch"], ["customers", "Customer"], ["declarers", "Declarer"]] as const) {
    const g = general.management[k]; const f = fpRowOf(k);
    row(`${label} — Consolidated USD management value (accounting + ≈ estimate)`, "USD", { dashboard: f.usd, summary: g.consolidatedUsd });
    row(`${label} — Estimated USD equivalent ≈ (Finance rate, CDF with no saved rate)`, "USD", { dashboard: f.fallbackUsd, summary: g.estimatedUsd ?? 0 });
    row(`${label} — CDF with no saved rate (unconverted native)`, "CDF", { dashboard: f.fallbackCdf !== 0 || f.unconvertedCdf === 0 ? f.fallbackCdf : f.unconvertedCdf, summary: g.unconvertedCdf });
  }
  row("Financial Position — Transport Payable (USD)", "USD", { dashboard: fpRow("transport"), summary: general.transport });
  row("Financial Position — Net Position (USD)", "USD", { dashboard: o.financialPosition.net, summary: general.cash + general.suppliers + general.branches + general.customers + general.declarers + general.transport + (["suppliers", "branches", "customers", "declarers"] as const).reduce((a, k) => a + (general.management[k].estimatedUsd ?? 0), 0) });

  // ---- stock
  const central = await getCentralBranch(); const centralRows = central ? ((await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? []) : [];
  const cRep = await getReportTable("central-stock", {});
  for (const cur of ["USD", "CDF"] as const) {
    const t = centralTotal(centralRows, cur);
    row("Central Stock value", cur, { dashboard: o.stockValuation[cur].central, module: t.total, detail: buildCentralStockExport({ rows: centralRows.map((r) => ({ ...r, category: null, status: "Active" })), currency: cur, generatedAt: "t" }).totalValue, report: totalsCell(cRep, new RegExp(`^Stock Value ${cur}`)), summary: cur === "USD" ? summary.centralStock.usd : summary.centralStock.cdf }, t.unvalued > 0 ? `${t.unvalued} Central product(s) not valued in ${cur} (no saved rate) — excluded and named everywhere; detail = the Central Stock download total` : "detail = the Central Stock download total");
  }
  const groups = await getDeclarerStockByDeclarer(); const dRep = await getReportTable("declarer-stock", {});
  for (const cur of ["USD", "CDF"] as const) {
    const complete = groups.filter((g) => g.valueIn[cur].complete);
    row("Declarer Stock value", cur, { dashboard: o.stockValuation[cur].declarer, module: complete.reduce((a, g) => a + g.valueIn[cur].total, 0), detail: complete.reduce((a, g) => a + (buildDeclarerStockExport({ group: g, currency: cur, generatedAt: "t" }).totalValue ?? 0), 0), report: totalsCell(dRep, new RegExp(`^Stock Value ${cur}`)), summary: cur === "USD" ? summary.declarerStock.usd : summary.declarerStock.cdf }, "detail = Σ per-declarer downloads");
  }
  const bRows = br.length ? await getBranchStockRowsForBranches(br.map((b) => b.id)) : new Map<string, { stockValueUsd: number; stockValueCdf: number }[]>();
  for (const cur of ["USD", "CDF"] as const) { let v = 0; for (const rs of bRows.values()) for (const r of rs) v += cur === "USD" ? r.stockValueUsd : r.stockValueCdf; row("Branch Stock value (carrying cost; other currency at the current company rate — documented convention)", cur, { dashboard: o.stockValuation[cur].branch, module: v }); }
  row("Central Stock quantity", "USD", { dashboard: o.centralStock.units, module: centralRows.reduce((a, r) => a + r.available, 0), report: totalsCell(cRep, /^Quantity/) }, "unit count");
  row("Declarer Stock quantity", "USD", { dashboard: o.declarerStock.units, module: groups.reduce((a, g) => a + g.totalQuantity, 0) }, "unit count");
  for (const cur of ["USD", "CDF"] as const) row("Total Stock Value (Central + Declarer + Branch)", cur, { dashboard: cur === "USD" ? o.totalStockValue.usd : o.totalStockValue.cdf, module: o.stockValuation[cur].central + o.stockValuation[cur].declarer + o.stockValuation[cur].branch });
  return lines;
}
