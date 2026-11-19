// 2026-11-19 — Expenses: precision, currency conversion, the General Report row, the selected PERIOD, and screen / export consistency.
// ACCOUNTING BASIS (identical in both places): the Expenses Ending Balance is CUMULATIVE through the period's last day — stored openings + every approved expense through that day (roll-forward), signed by the Reports' rule
// (a Decrease / settlement subtracts), each CDF movement valued at ITS OWN saved rate, else (an opening balance, or an expense saved without a rate) at the active Finance rate (≈ fallback), else left out and named. The General Report
// row (getGeneralReportExpenses → getExpenseEndingBalanceBreakdown) and the Expenses report (buildExpenseBalanceSection + the same breakdown note) read the same functions with the same as-of day = the period end, so they cannot differ.
// PRECISION: nothing is rounded while computing (the breakdown is the exact floating-point sum); rounding happens ONLY when a figure is displayed (fmtUsdCell → cents) and the Variance adds the displayed (cent-rounded) rows.
// Why generalReport.test.ts once failed: its independent oracle counted a rate-less CDF amount as 0, but a 50 FC transaction-charge expense (no saved rate) is valued at the Finance rate — 50 ÷ 2,350 = $0.0213 — exactly the difference.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import fs from "node:fs";
import path from "node:path";
import bcrypt from "bcryptjs";
import ExcelJS from "exceljs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prisma } from "../lib/db";
import { fmtUsdCell, fmtDate, fmtDateInput, parseBusinessDate, todayInZone } from "../lib/format";
import { parseReportMoney } from "../lib/reportCellSort";

let token = "";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any; const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect() {}, notFound() {}, useRouter: () => ({ refresh() {}, push() {}, replace() {} }), usePathname: () => "/reports", useSearchParams: () => new URLSearchParams() };
  return origLoad.call(this, request, ...rest);
};
const root = path.join(__dirname, "..");
const D = (s: string) => new Date(`${s}T00:00:00.000Z`);
const tag = `[test] egr ${Date.now()}`; let ready = false; let categoryId = "", userId = "";
const urlOf = () => process.env.DATABASE_URL ?? /^DATABASE_URL\s*=\s*"?([^"\n]+)"?/m.exec(fs.existsSync(path.join(root, ".env")) ? fs.readFileSync(path.join(root, ".env"), "utf8") : "")?.[1] ?? "";
const CUSTOM = { from: "2031-03-01", to: "2031-03-31" }, LATER = { from: "2031-03-01", to: "2031-04-30" };
let fin = 0; const base: Record<string, number> = {};
const asOfOf = (p: { to: string }) => p.to;
const filters = async (p: { from: string; to: string }) => (await import("../lib/reports")).parseReportFilters(new URLSearchParams({ from: p.from, to: p.to }));
const usdAt = async (p: { from: string; to: string }) => { const { getGeneralReportExpenses } = await import("../lib/managementSummary"); const f = await filters(p); return (await getGeneralReportExpenses({ range: { from: f.from!, to: f.to! } })).usd; };

before(async () => {
  const url = urlOf(); if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) return; try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  const r = await prisma.exchangeRate.findFirst({ orderBy: { effectiveAt: "desc" }, select: { rate: true } }); if (!r || !(r.rate > 0)) return; fin = r.rate;
  base.custom = await usdAt(CUSTOM); base.later = await usdAt(LATER);
  categoryId = (await prisma.expenseCategory.create({ data: { name: `${tag} cat` } })).id;
  const mk = (n: string, o: { currency: string; amount: number; date: string; rate?: number | null; decrease?: boolean; status?: string }) => prisma.companyExpense.create({ data: { description: `${tag} ${n}`, categoryId, status: o.status ?? "approved", currency: o.currency, amount: o.amount, date: D(o.date), branchId: null, exchangeRate: o.rate ?? null, affectsBranchBalance: false, balanceEffect: o.decrease ? "decrease" : "increase" } as never });
  await prisma.expenseOpeningBalance.create({ data: { categoryId, currency: "CDF", amount: 1_000_000, branchId: null, effectiveDate: D("2031-01-01") } });
  await prisma.expenseOpeningBalance.create({ data: { categoryId, currency: "USD", amount: 100, branchId: null, effectiveDate: D("2031-01-01") } });
  await mk("E1 saved rate", { currency: "CDF", amount: 235_000, date: "2031-02-10", rate: 2300 });
  await mk("E2 no rate", { currency: "CDF", amount: 50, date: "2031-03-05" });
  await mk("E3 usd", { currency: "USD", amount: 12.34, date: "2031-03-10" });
  await mk("E4 decrease", { currency: "USD", amount: 5, date: "2031-03-12", decrease: true });
  await mk("E5 after the custom period", { currency: "CDF", amount: 470_000, date: "2031-04-02", rate: 2400 });
  await mk("E6 pending", { currency: "USD", amount: 99, date: "2031-03-15", status: "pending" });
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "super_admin" } });
  const user = await prisma.user.create({ data: { name: `${tag} u`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: await bcrypt.hash("pw-test-1234", 4), roleId: role.id, allBranches: true } }); userId = user.id;
  token = `${tag}-tok`; await prisma.session.create({ data: { token, userId, expiresAt: new Date(Date.now() + 3_600_000) } }); ready = true;
});
after(async () => {
  M._load = origLoad;
  await prisma.companyExpense.deleteMany({ where: { description: { startsWith: tag } } }).catch(() => {}); await prisma.expenseOpeningBalance.deleteMany({ where: { categoryId } }).catch(() => {}); if (categoryId) await prisma.expenseCategory.delete({ where: { id: categoryId } }).catch(() => {});
  if (userId) { await prisma.auditLog.deleteMany({ where: { userId } }).catch(() => {}); await prisma.session.deleteMany({ where: { userId } }).catch(() => {}); await prisma.user.delete({ where: { id: userId } }).catch(() => {}); }
  await prisma.$disconnect();
});

describe("precision and conversion: the exact sum, rounded only for display", () => {
  test("the custom period moves the General Report Expenses by EXACTLY the fixtures' policy value (saved rate → Finance fallback), with no premature rounding; later movements, pending records and the rate-less record's fallback behave per policy", async (t) => {
    if (!ready) return t.skip("no local test database / no Finance rate");
    // custom period (to 31 Mar): openings USD 100 + CDF 1,000,000 ÷ Finance; E1 235,000 ÷ 2,300 (its own rate); E2 50 ÷ Finance (fallback); E3 +12.34; E4 −5 (a Decrease). E5 (2 Apr) and E6 (pending) are NOT in it.
    const expectedCustom = 100 + 1_000_000 / fin + 235_000 / 2_300 + 50 / fin + 12.34 - 5;
    const dCustom = (await usdAt(CUSTOM)) - base.custom; assert.ok(Math.abs(dCustom - expectedCustom) < 1e-9, `exact: ${dCustom} vs ${expectedCustom}`);
    // later period (to 30 Apr) additionally contains E5 at ITS OWN rate 2,400 — never at today's rate
    const dLater = (await usdAt(LATER)) - base.later; assert.ok(Math.abs(dLater - (expectedCustom + 470_000 / 2_400)) < 1e-9, `later: ${dLater}`);
    assert.ok(Math.abs((dLater - dCustom) - 470_000 / 2_400) < 1e-9, "the movement after the custom period end appears only in the later period, once");
  });
  test("a CDF amount with no saved rate is valued at the Finance rate and NAMED as a fallback; a saved-rate amount is NOT; nothing is silently zero", async (t) => {
    if (!ready) return t.skip("no local test database / no Finance rate");
    const { getExpenseEndingBalanceBreakdown } = await import("../lib/expenses"); const b = await getExpenseEndingBalanceBreakdown(asOfOf(CUSTOM));
    const mine = b.fallback.filter((x) => x.ref.includes("E2") || x.cdf === 50 || x.cdf === 1_000_000); assert.ok(b.fallback.some((x) => x.cdf === 50 && Math.abs(x.usd - 50 / fin) < 1e-12), "E2 (50 FC, no rate) at the Finance rate"); assert.ok(b.fallback.some((x) => x.kind === "opening" && x.cdf >= 1_000_000), "the CDF opening balance (stores no rate) at the Finance rate"); void mine;
    assert.ok(!b.fallback.some((x) => x.cdf === 235_000), "E1 carries its own saved rate → not a fallback"); assert.equal(b.missing.filter((m) => /egr/.test(m.ref)).length, 0, "with a Finance rate nothing of ours is left unconverted"); assert.ok(Math.abs(b.balance.CDF - (b.convertedCdf + b.unconvertedCdf)) < 1e-6, "balance.CDF = converted + unconverted (no CDF lost)");
  });
  test("display rounding only: the row cell is the cent-rounded exact value, and the Variance is the sum of the displayed rows", async (t) => {
    if (!ready) return t.skip("no local test database / no Finance rate");
    const { getReportTable } = await import("../lib/reports"); const { getGeneralReportExpenses } = await import("../lib/managementSummary"); const table = await getReportTable("general", {}); const exact = (await getGeneralReportExpenses({})).usd;
    assert.equal(table.rows.find((r) => r[0] === "Expenses")![1], fmtUsdCell(exact), "the cell is fmtUsdCell of the EXACT value"); assert.ok(Math.abs(parseReportMoney(table.rows.find((r) => r[0] === "Expenses")![1])! - exact) <= 0.005 + 1e-9, "never off by more than half a cent");
    const shown = table.rows.map((r) => parseReportMoney(r[1])!); assert.ok(Math.abs(parseReportMoney(table.totals![1])! - Math.round(shown.reduce((a, v) => a + v, 0) * 100) / 100) < 0.0051, "Variance = Σ displayed rows");
  });
});

describe("the selected period: General Report == Expenses report == exports, for a custom range and for a predefined (this month) range", () => {
  const monthRange = async () => { const { getConfiguredTimezone } = await import("../lib/timezone"); const t = todayInZone(await getConfiguredTimezone()); const [y, m] = t.split("-").map(Number); return { from: `${y}-${String(m).padStart(2, "0")}-01`, to: fmtDateInput(new Date(Date.UTC(y, m, 0))) }; };
  const check = async (label: string, p: { from: string; to: string }) => {
    const { getReportTable } = await import("../lib/reports"); const f = await filters(p);
    const gen = await getReportTable("general", f), exp = await getReportTable("company-expense", f);
    const genCell = String(gen.rows.find((r) => r[0] === "Expenses")![1]);
    // the Expenses report states the USD figure the General Report shows, for the SAME period (heading + a CSV note)
    const subtitle = String(exp.subtitle); assert.ok(subtitle.includes(`as on the Faraj General Report: ${genCell}`), `${label}: Expenses report heading ${subtitle.slice(0, 260)} vs General Report ${genCell}`);
    assert.ok((exp.notes ?? []).some((n) => n.includes(genCell)), `${label}: CSV note carries the same figure`);
    // the report is for the selected period (not silently live): its resolved range and heading are the period; Ending Balance rolls forward through the period end
    assert.ok(subtitle.includes(`${fmtDate(parseBusinessDate(p.from))} → ${fmtDate(parseBusinessDate(p.to))}`) || p.from === p.to, `${label}: the heading names the selected period, not the live date: ${subtitle.slice(0, 120)}`);
    const { getExpenseReportEndingBalances } = await import("../lib/expenses"); const end = await getExpenseReportEndingBalances(p.to);
    const endCell = String(exp.totals![5]); const cdf = /CDF (-?[\d,.]+)/.exec(endCell), usd = /USD (-?[\d,.]+)/.exec(endCell);
    assert.ok(Math.abs((cdf ? Number(cdf[1].replace(/,/g, "")) : 0) - end.CDF) < 0.51 && Math.abs((usd ? Number(usd[1].replace(/,/g, "")) : 0) - end.USD) < 0.011, `${label}: the report's Ending Balance totals == getExpenseReportEndingBalances(as of ${p.to}) — what the General Report values`);
    // opening + period activity = ending on every row (no expense omitted or duplicated)
    for (const r of exp.rows) assert.ok(Math.abs(Number(r[3]) + Number(r[4]) - Number(r[5])) < 0.0051, `${label}: ${r[0]} ${r[2]}: Opening + Period = Ending`);
    return { genCell, exp, f };
  };
  test("custom range 1–31 Mar 2031: same period, same figure, the 2 Apr expense and the pending record are not in it", async (t) => {
    if (!ready) return t.skip("no local test database / no Finance rate");
    const { exp } = await check("custom", CUSTOM); const rows = exp.rows.filter((r) => String(r[0]).startsWith(tag)); const cdf = rows.find((r) => r[2] === "CDF")!, usd = rows.find((r) => r[2] === "USD")!;
    assert.deepEqual([cdf[3], cdf[4], cdf[5]], [1_000_000 + 235_000, 50, 1_000_000 + 235_000 + 50], "CDF: opening incl. the 10 Feb expense (before the period), 50 in the period, ending");
    assert.ok(Math.abs(Number(usd[3]) - 100) < 1e-9 && Math.abs(Number(usd[4]) - (12.34 - 5)) < 1e-9 && Math.abs(Number(usd[5]) - (100 + 12.34 - 5)) < 1e-9, "USD: the Decrease subtracts; the pending 99 is absent");
  });
  test("a longer period includes the 2 Apr expense exactly once; the Ending Balance changes by that amount only", async (t) => {
    if (!ready) return t.skip("no local test database / no Finance rate");
    const { exp } = await check("later", LATER); const cdf = exp.rows.find((r) => String(r[0]).startsWith(tag) && r[2] === "CDF")!; assert.equal(cdf[5], 1_000_000 + 235_000 + 50 + 470_000);
  });
  test("predefined period (this month, live data): General Report == Expenses report for the same dates", async (t) => {
    if (!ready) return t.skip("no local test database / no Finance rate");
    await check("this month", await monthRange());
  });
  test("exports of the same period carry the same figure: CSV note, Excel heading, PDF, print", async (t) => {
    if (!ready) return t.skip("no local test database / no Finance rate");
    const { getReportTable } = await import("../lib/reports"); const f = await filters(CUSTOM); const gen = await getReportTable("general", f); const genCell = String(gen.rows.find((r) => r[0] === "Expenses")![1]);
    const route = async (fmt: string, type: string) => { const mod = await import(`../app/api/reports/[type]/${fmt}/route`); return mod.GET(new Request(`http://localhost/api/reports/${type}/${fmt}?from=${CUSTOM.from}&to=${CUSTOM.to}`), { params: Promise.resolve({ type }) }) as Promise<Response>; };
    const csv = await (await route("csv", "company-expense")).text(); assert.ok(csv.includes(genCell), "CSV (note row) carries the General Report figure"); assert.ok(csv.includes(tag.slice(0, 5)) || csv.length > 100);
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await (await route("excel", "company-expense")).arrayBuffer()); const cells: string[] = []; wb.worksheets[0].eachRow((r) => r.eachCell((c) => cells.push(String(c.value ?? "")))); assert.ok(cells.some((x) => x.includes(genCell)), "Excel carries the figure");
    const pdf = Buffer.from(await (await route("pdf", "company-expense")).arrayBuffer()); assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    const { default: Doc } = await import("../components/reports/ReportDocument"); const exp = await getReportTable("company-expense", f); const settings = { companyName: "Co", companyLogo: "", companyAddress: "", companyPhone: "", companyEmail: "", companyRegistrationNumber: "", companyTaxNumber: "" } as never;
    const print = renderToStaticMarkup(createElement(Doc as never, { table: exp, settings, meta: { color: "#0e7c6b", title: "Expenses Report" }, userName: "u", filterLabel: "", tz: "UTC" } as never)); assert.ok(print.replace(/<!-- -->/g, "").includes(genCell), "print carries the figure");
    // and the General Report's own CSV / Excel for that period show the same cell
    const gcsv = await (await route("csv", "general")).text(); assert.ok(gcsv.includes("Expenses") && gcsv.includes(genCell.replace(/[()$,]/g, "") ) || gcsv.includes(genCell.replace(/^\(\$|\)$/g, "")), "General Report CSV row");
  });
});
