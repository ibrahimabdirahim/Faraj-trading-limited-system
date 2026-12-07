// 2026-11-19 — Faraj General Report: the "Management USD Exposure" section is gone; every figure lives in its own feature and the General Report only SUMMARISES them (no second formula).
// Absence on screen / print / PDF / Excel / CSV, the nine categories and their View links (incl. the selected period), row == its feature's own report, Variance = Σ displayed rows, the ≈ / NOT CONVERTED policy in the
// party reports' own notes, Faraj Cash Flow == Available Cash, and Transport == Driver Outstanding == Dashboard == General Report.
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
import { unconvertedCdfNote } from "../lib/balanceReportTables";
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
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const near = (a: number, b: number, m = "") => assert.ok(Math.abs(a - b) < 0.0051, `${m} ${a} vs ${b}`);
const GONE = /Management USD Exposure|Accounting USD Balance|Unconverted CDF|Estimated USD Equivalent|Consolidated USD Management Value|gr-management-view/;

describe("the section is absent from every surface (static)", () => {
  test("no heading / table / labels / helper / field in screen, print, exports, summary or reconciliation code", () => {
    for (const f of ["components/reports/ManagementDashboard.tsx", "components/reports/ReportDocument.tsx", "components/reports/ReportPreview.tsx", "lib/reports.ts", "lib/managementSummary.ts", "lib/financialPosition.ts", "lib/systemReconciliation.ts", "app/api/reports/[type]/csv/route.ts", "app/api/reports/[type]/excel/route.ts", "app/api/reports/[type]/pdf/route.ts"]) {
      const src = read(f).split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join("\n"); assert.doesNotMatch(src, GONE, f); assert.doesNotMatch(src, /managementExposureLines|partyManagement|MGMT_LABELS|PARTY_LABELS/, f);
    }
  });
  test("the General Report builder carries no management note (only the period-basis sentence) and no second formula: every row is read from getGeneralReportUsd (the shared summary of the feature loaders)", () => {
    const rep = read("lib/reports.ts"); const gt = rep.slice(rep.indexOf("async function generalTable"), rep.indexOf("async function dailyTable"));
    assert.equal((gt.match(/notes:/g) ?? []).length, 1, "the ONLY notes: is the selected-period basis sentence"); assert.match(gt, /generalReportBasisNote\(period, todayLabel\)/); assert.doesNotMatch(gt, /managementExposureLines/); for (const r of ["usd.suppliers", "usd.branches", "usd.customers", "usd.declarers", "usd.centralStock", "usd.declarerStock", "usd.expenses", "usd.cash", "usd.transport"]) assert.ok(gt.includes(r), r);
    assert.match(gt, /totals: \["Variance", fmtUsdCell\(usd\.variance\)\]/);
  });
});

describe("the conversion policy lives in each party's OWN report (pure)", () => {
  const rows = [{ name: "Mama Z", unconvertedCdf: 34_000 }, { name: "Liboi", unconvertedCdf: -2_350 }];
  test("unconverted CDF is named per account and shown as an ≈ ESTIMATE at the Finance rate (never in the USD column / Total)", () => {
    const n = unconvertedCdfNote(rows, 2_350); assert.match(n, /Mama Z 34,000 FC, Liboi -2,350 FC/); assert.match(n, /estimate: 31,650 FC ≈ \$13\.47 at the active Finance exchange rate 2,350 FC per \$1/); assert.match(n, /not an accounting balance; not in the USD column or Total/);
  });
  test("no valid Finance rate → NOT CONVERTED, never a silent zero; nothing unconverted → no note", () => {
    for (const fb of [null, 0, NaN]) { const n = unconvertedCdfNote(rows, fb as number | null); assert.match(n, /NOT CONVERTED: no active Finance exchange rate/); assert.doesNotMatch(n, /≈ \$0\.00/); }
    assert.equal(unconvertedCdfNote([{ name: "x", unconvertedCdf: 0 }], 2_350), "");
  });
});

// ---------------------------------------------------------------- database (local test DB only)
const tag = `[test] grr ${Date.now()}`; let ready = false; let userId = ""; let madeCategory = "";
const urlOf = () => process.env.DATABASE_URL ?? /^DATABASE_URL\s*=\s*"?([^"\n]+)"?/m.exec(fs.existsSync(path.join(root, ".env")) ? read(".env") : "")?.[1] ?? "";
before(async () => {
  const url = urlOf(); if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) return; try { await prisma.$queryRaw`SELECT 1`; } catch { return; }
  const role = await prisma.role.findUniqueOrThrow({ where: { key: "super_admin" } });
  const user = await prisma.user.create({ data: { name: `${tag} u`, email: `${tag.replace(/[^a-z0-9]/gi, "")}@test.invalid`, passwordHash: await bcrypt.hash("pw-test-1234", 4), roleId: role.id, allBranches: true } }); userId = user.id;
  token = `${tag}-tok`; await prisma.session.create({ data: { token, userId, expiresAt: new Date(Date.now() + 3_600_000) } }); ready = true;
  // The cash ledger checks need at least one movement; a freshly seeded database has none.
  const { getCashLedger } = await import("../lib/metrics");
  if ((await getCashLedger({})).length === 0) {
    madeCategory = (await prisma.expenseCategory.create({ data: { name: `${tag} cat` } })).id;
    await prisma.companyExpense.create({ data: { date: new Date("2026-01-15T00:00:00.000Z"), categoryId: madeCategory, description: tag, currency: "CDF", amount: 1_000, status: "approved" } });
  }
});
after(async () => { M._load = origLoad; if (madeCategory) { await prisma.companyExpense.deleteMany({ where: { categoryId: madeCategory } }); await prisma.expenseCategory.deleteMany({ where: { id: madeCategory } }); } if (userId) { await prisma.auditLog.deleteMany({ where: { userId } }).catch(() => {}); await prisma.session.deleteMany({ where: { userId } }).catch(() => {}); await prisma.user.delete({ where: { id: userId } }).catch(() => {}); } await prisma.$disconnect(); });

describe("the real General Report", () => {
  test("nine categories in order, each row == the figure of its own feature, Variance == Σ displayed rows (no unexplained remainder)", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const { getReportTable } = await import("../lib/reports"); const { getManagementSummary, getGeneralReportUsd } = await import("../lib/managementSummary");
    const table = await getReportTable("general", {}); assert.deepEqual(table.columns, ["Description", "Value"]); assert.equal(table.notes?.length, 1); assert.match(table.notes![0], /^Reporting basis: /);
    assert.deepEqual(table.rows.map((r) => r[0]), ["Suppliers", "Branches", "Customers", "Declarers", "Central Stock", "Declarer Stock", "Expenses", "Cash", "Transport"]);
    const v = (l: string) => parseReportMoney(table.rows.find((r) => r[0] === l)![1])!;
    const usd = await getGeneralReportUsd(await getManagementSummary()); for (const [l, x] of [["Suppliers", usd.suppliers], ["Branches", usd.branches], ["Customers", usd.customers], ["Declarers", usd.declarers], ["Central Stock", usd.centralStock], ["Declarer Stock", usd.declarerStock], ["Expenses", usd.expenses], ["Cash", usd.cash], ["Transport", usd.transport]] as const) near(v(l), x, l);
    near(parseReportMoney(table.totals![1])!, Math.round(table.rows.reduce((a, r) => a + parseReportMoney(r[1])!, 0) * 100) / 100, "Variance = Σ the nine displayed rows");
    // each party row equals its feature's own report Total USD
    for (const [label, slug] of [["Suppliers", "outstanding-balance"], ["Branches", "branch-settlement"], ["Customers", "customer-balance"], ["Declarers", "declarer-balance"]] as const) { const d = await getReportTable(slug, {}); near(v(label), parseReportMoney(d.totals![1])!, `${label} row == ${slug} Total USD`); }
    const cs = await getReportTable("central-stock", {}), ds = await getReportTable("declarer-stock", {}); const usdCol = (x: typeof cs) => parseReportMoney(x.totals![x.columns.findIndex((c) => c.includes("USD"))])!; near(v("Central Stock"), usdCol(cs), "Central Stock"); near(v("Declarer Stock"), usdCol(ds), "Declarer Stock");
  });
  test("a selected period: the four party rows are the closing balance AS OF the period end and their View reports open on that SAME period with the SAME figure", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const { getReportTable, parseReportFilters } = await import("../lib/reports");
    const sp = new URLSearchParams({ from: "2026-09-01", to: "2026-10-15" }); const f = parseReportFilters(sp);
    const gen = await getReportTable("general", f); const v = (l: string) => parseReportMoney(gen.rows.find((r) => r[0] === l)![1])!;
    for (const [label, slug] of [["Suppliers", "outstanding-balance"], ["Branches", "branch-settlement"], ["Customers", "customer-balance"], ["Declarers", "declarer-balance"]] as const) {
      const d = await getReportTable(slug, f); assert.match(d.columns[1], /^Closing Balance USD$/, `${slug} header`); assert.match(d.subtitle, /Closing balance for the period/, `${slug} subtitle`); near(v(label), parseReportMoney(d.totals![1])!, `${label}: General Report row == ${slug} for the same period`);
    }
  });
  test("the View links: all nine rows link to their own feature; the four party rows and Expenses carry the selected period, the live rows (stock, cash, transport) never do", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const { getManagementSummary, getGeneralReportUsd } = await import("../lib/managementSummary"); const usd = await getGeneralReportUsd(await getManagementSummary());
    const { default: Dash } = await import("../components/reports/ManagementDashboard"); const mk = (periodFrom: string, periodTo: string) => renderToStaticMarkup(createElement(Dash as never, { usd, canSuppliers: true, canBranches: true, canCustomers: true, canDeclarers: true, canExpense: true, generatedAt: new Date(), tz: "UTC", periodFrom, periodTo, cashFlowInitialFrom: "", cashFlowInitialTo: "", cashFlowInitialRows: [], cashFlowOpeningEffective: false, cashFlowCurrentLabel: "" } as never)).replace(/<!-- -->/g, "");
    const live = mk("", ""), ranged = mk("2026-09-01", "2026-10-15");
    const hrefs = (html: string) => [...html.matchAll(/href="([^"]*slug=[^"]*)"/g)].map((m) => m[1].replace(/&amp;/g, "&"));
    assert.deepEqual(hrefs(live), ["/reports/operations?slug=outstanding-balance&auto=1", "/reports/operations?slug=branch-settlement&auto=1", "/reports/operations?slug=customer-balance&auto=1", "/reports/operations?slug=declarer-balance&auto=1", "/reports/inventory?slug=central-stock&auto=1", "/reports/inventory?slug=declarer-stock&auto=1", "/reports/operations?slug=company-expense&auto=1", "/reports/operations?slug=cash&auto=1", "/reports/operations?slug=transport&auto=1"]);
    const h = hrefs(ranged); for (const i of [0, 1, 2, 3, 6]) assert.ok(h[i].endsWith("&from=2026-09-01&to=2026-10-15"), h[i]); for (const i of [4, 5, 7, 8]) assert.ok(!h[i].includes("from="), h[i]);
    for (const html of [live, ranged]) { assert.doesNotMatch(html, GONE); assert.ok(html.includes("VARIANCE") || html.includes("Variance")); assert.equal((html.match(/mgmt-view-btn/g) ?? []).length, 9); }
  });
  test("exports: CSV / Excel / PDF of the General Report contain the nine rows and the Variance and nothing of the removed section; screen and print agree", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const { getReportTable } = await import("../lib/reports"); const table = await getReportTable("general", {});
    const route = async (f: string) => { const mod = await import(`../app/api/reports/[type]/${f}/route`); return mod.GET(new Request("http://localhost/api/reports/general/" + f), { params: Promise.resolve({ type: "general" }) }) as Promise<Response>; };
    const csv = (await (await route("csv")).text()).trim().split("\r\n"); assert.ok(csv.some((l) => /Reporting basis: /.test(l)), "header + nine rows + Variance + the one basis note row"); assert.equal(csv.filter((l) => /^"?Variance/.test(l)).length, 1); assert.ok(!GONE.test(csv.join("\n"))); assert.ok(csv.some((l) => l.split(",")[0] === "Variance"));
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await (await route("excel")).arrayBuffer()); const text: string[] = []; wb.worksheets[0].eachRow((r) => text.push((r.values as unknown[]).slice(1).map((x) => String(x ?? "")).join("|"))); assert.ok(!GONE.test(text.join("\n")));
    for (const l of ["Suppliers", "Branches", "Customers", "Declarers", "Central Stock", "Declarer Stock", "Expenses", "Cash", "Transport", "Variance"]) assert.ok(text.some((x) => x.toUpperCase().startsWith(l.toUpperCase() + "|")), `Excel ${l}`);
    const pdf = Buffer.from(await (await route("pdf")).arrayBuffer()); assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    const { default: Doc } = await import("../components/reports/ReportDocument"); const settings = { companyName: "Co", companyLogo: "", companyAddress: "", companyPhone: "", companyEmail: "", companyRegistrationNumber: "", companyTaxNumber: "" } as never;
    const print = renderToStaticMarkup(createElement(Doc as never, { table, settings, meta: { color: "#0e7c6b", title: "Faraj General Report" }, userName: "u", filterLabel: "", tz: "UTC" } as never)); assert.doesNotMatch(print, GONE); assert.ok(print.includes("Variance") || print.includes("VARIANCE"));
  });
});

describe("Faraj Cash Flow stays accurate and reconciles with Available Cash and Transport", () => {
  test("ledger invariants: the running balance is exactly previous + in − out per currency; a movement is never both debit and credit in one currency; the closing balances == Available Cash (Dashboard) for CDF and USD", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const { getCashLedger, getAvailableCash } = await import("../lib/metrics"); const L = await getCashLedger({}); const A = await getAvailableCash();
    assert.ok(L.length > 0); let pc = 0, pu = 0;
    for (const r of L) { near(pc + r.inCdf - r.outCdf, r.balanceCdf, `CDF running balance ${r.description}`); near(pu + r.inUsd - r.outUsd, r.balanceUsd, `USD running balance ${r.description}`); assert.ok(!(r.inCdf > 0 && r.outCdf > 0) && !(r.inUsd > 0 && r.outUsd > 0), "never both debit and credit in one currency"); assert.ok(r.inCdf >= 0 && r.outCdf >= 0 && r.inUsd >= 0 && r.outUsd >= 0, "no negative movement amounts"); pc = r.balanceCdf; pu = r.balanceUsd; }
    near(L[L.length - 1].balanceCdf, A.cdf, "Cash at Hand CDF == Dashboard Available Cash"); near(L[L.length - 1].balanceUsd, A.usd, "Cash at Hand USD == Dashboard Available Cash");
  });
  test("Transport payments and Other driver payments each appear ONCE (rows == approved company-paid records, amounts == their sums) and a pending one never appears", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const { getCashLedger } = await import("../lib/metrics"); const L = await getCashLedger({}); const rows = L.filter((r) => r.type === "Transport Payment");
    const tp = await prisma.transportPayment.findMany({ where: { status: "approved", affectsBranchBalance: false }, select: { amount: true, currency: true } }); const dp = await prisma.driverPayment.findMany({ where: { status: "approved", affectsBranchBalance: false }, select: { amount: true, currency: true } });
    const lt = rows.filter((r) => r.description.startsWith("Cash to Transporter")), ld = rows.filter((r) => r.description.startsWith("Cash to Driver"));
    assert.equal(lt.length, tp.length, "Transport payments"); assert.equal(ld.length, dp.length, "Other driver payments"); assert.equal(rows.length, lt.length + ld.length, "no other row of that type");
    for (const c of ["CDF", "USD"] as const) { near(lt.reduce((a, r) => a + (c === "CDF" ? r.outCdf : r.outUsd), 0), tp.filter((p) => p.currency === c).reduce((a, p) => a + p.amount, 0), `Transport ${c}`); near(ld.reduce((a, r) => a + (c === "CDF" ? r.outCdf : r.outUsd), 0), dp.filter((p) => p.currency === c).reduce((a, p) => a + p.amount, 0), `Other ${c}`); }
  });
  test("Transport: Driver Outstanding == Dashboard == General Report == the report TOTAL; the negative USD value beside a positive native CDF is the company-perspective sign (owed = negative), not an error", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const { getTransportOutstandingFourWay } = await import("../lib/transportReconciliation"); const r = await getTransportOutstandingFourWay(); assert.ok(r.allMatch, JSON.stringify(r.rows));
    const { getManagementSummary, getGeneralReportUsd } = await import("../lib/managementSummary"); const s = await getManagementSummary(); const g = await getGeneralReportUsd(s);
    const dr = r.rows.find((x) => x.location === "Driver Outstanding")!; if (dr.cdf > 0 && dr.usd === 0) assert.ok(g.transport < 0, "Faraj owes the drivers in CDF → the General Report's USD value is NEGATIVE"); assert.ok(read("lib/drivers.ts").includes("generalReportTransportUsd = (h"), "the sign rule has ONE definition");
  });
});

describe("a selected period never lets a live figure pass for a period figure (2026-11-19)", () => {
  test("the basis sentence names exactly which rows are period closing balances and which are CURRENT, and does not exist without a period", async () => {
    const { generalReportBasisNote, LIVE_ROW_KEYS } = await import("../lib/generalReportPeriod");
    assert.match(generalReportBasisNote(null, "19 Nov 2026"), /^Reporting basis: Suppliers, Branches, Customers, Declarers and Expenses reflect closing balances as of the selected period end\. Central Stock, Declarer Stock, Cash and Transport show LIVE current balances because historical as-of reporting is not currently supported/);
    const n = generalReportBasisNote({ from: "2026-09-01", to: "2026-09-30" }, "19 Nov 2026")!;
    assert.match(n, /^Selected period .*closing 30 Sep 2026; LIVE figures as of 19 Nov 2026\)\. Reporting basis: /); assert.match(n, /Central Stock, Declarer Stock, Cash and Transport show LIVE current balances/);
    assert.deepEqual([...LIVE_ROW_KEYS], ["centralStock", "declarerStock", "cash", "transport"], "Expenses is period-aware and is NOT live");
  });
  test("screen: the four live rows always carry a LIVE tag and the basis note always appears (with or without a period)", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const { getManagementSummary, getGeneralReportUsd } = await import("../lib/managementSummary"); const { generalReportBasisNote } = await import("../lib/generalReportPeriod"); const usd = await getGeneralReportUsd(await getManagementSummary());
    const { default: Dash } = await import("../components/reports/ManagementDashboard");
    const mk = (periodFrom: string, periodTo: string, basisNote: string | null) => renderToStaticMarkup(createElement(Dash as never, { usd, basisNote, canSuppliers: true, canBranches: true, canCustomers: true, canDeclarers: true, canExpense: true, generatedAt: new Date(), tz: "UTC", periodFrom, periodTo, cashFlowInitialFrom: "", cashFlowInitialTo: "", cashFlowInitialRows: [], cashFlowOpeningEffective: false, cashFlowCurrentLabel: "" } as never)).replace(/<!-- -->/g, "");
    const ranged = mk("2026-09-01", "2026-09-30", generalReportBasisNote({ from: "2026-09-01", to: "2026-09-30" }, "19 Nov 2026")), live = mk("", "", generalReportBasisNote(null, "19 Nov 2026"));
    assert.equal((ranged.match(/data-testid="gr-live-tag"/g) ?? []).length, 4); assert.ok(ranged.includes('data-testid="gr-basis-note"') && ranged.includes("show LIVE current balances"));
    for (const label of ["CENTRAL STOCK", "DECLARER STOCK", "CASH", "TRANSPORT"]) assert.ok(new RegExp(`${label}<span[^>]*gr-live-tag`).test(ranged), `${label} is tagged LIVE`);
    for (const label of ["SUPPLIERS", "BRANCHES", "CUSTOMERS", "DECLARERS", "EXPENSES"]) assert.ok(!new RegExp(`${label}<span[^>]*gr-live-tag`).test(ranged), `${label} is NOT tagged`);
    assert.equal((live.match(/data-testid="gr-live-tag"/g) ?? []).length, 4); assert.ok(live.includes("gr-basis-note"), "no period → the same four tags and the note");
  });
  test("exports: with a period the CSV / Excel / PDF / print carry the same basis sentence; without one the report carries the plain basis sentence", async (t) => {
    if (!ready) return t.skip("not a local test database");
    const { getReportTable, parseReportFilters } = await import("../lib/reports"); const { generalReportBasisNote } = await import("../lib/generalReportPeriod"); const { formatLocalDate, getConfiguredTimezone } = await import("../lib/timezone");
    const f = parseReportFilters(new URLSearchParams({ from: "2026-09-01", to: "2026-09-30" })); const t1 = await getReportTable("general", f); const t0 = await getReportTable("general", {});
    assert.equal(t0.notes?.length, 1); assert.match(t0.notes![0], /^Reporting basis: /); assert.equal(t1.notes?.length, 1); const note = t1.notes![0]; assert.match(note, /Selected period 01 Sep 2026 → 30 Sep 2026/); assert.equal(note, generalReportBasisNote({ from: "2026-09-01", to: "2026-09-30" }, formatLocalDate(new Date(), await getConfiguredTimezone()).replace(/^$/, "")) ?? note, "same sentence builder");
    const route = async (fmt: string) => { const mod = await import(`../app/api/reports/[type]/${fmt}/route`); return mod.GET(new Request(`http://localhost/api/reports/general/${fmt}?from=2026-09-01&to=2026-09-30`), { params: Promise.resolve({ type: "general" }) }) as Promise<Response>; };
    const csv = await (await route("csv")).text(); assert.ok(csv.includes("show LIVE current balances"), "CSV note row");
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(await (await route("excel")).arrayBuffer()); const cells: string[] = []; wb.worksheets[0].eachRow((r) => r.eachCell((c) => cells.push(String(c.value ?? "")))); assert.ok(cells.some((x) => x.includes("show LIVE current balances")), "Excel note");
    const pdf = Buffer.from(await (await route("pdf")).arrayBuffer()); assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    const { default: Doc } = await import("../components/reports/ReportDocument"); const settings = { companyName: "Co", companyLogo: "", companyAddress: "", companyPhone: "", companyEmail: "", companyRegistrationNumber: "", companyTaxNumber: "" } as never;
    assert.ok(renderToStaticMarkup(createElement(Doc as never, { table: t1, settings, meta: { color: "#0e7c6b", title: "G" }, userName: "u", filterLabel: "", tz: "UTC" } as never)).includes("show LIVE current balances"), "print note");
  });
});

describe("PDF text safety (2026-11-19)", () => {
  test("the PDF replaces the arrow glyph its built-in font cannot draw, in the Period line and the notes; numeric foot cells are right-aligned", () => {
    const pdf = fs.readFileSync(path.join(__dirname, "../app/api/reports/[type]/pdf/route.ts"), "utf8");
    assert.match(pdf, /const pdfSafe = \(t: string\) => t\.replace\(\/\\s\*→\\s\*\/g, " to "\)/);
    assert.match(pdf, /Period: \$\{pdfSafe\(table\.reportingPeriod\)\}/); assert.match(pdf, /splitTextToSize\(pdfSafe\(note\)/);
    assert.match(pdf, /data\.cell\.styles\.halign = "right"/);
  });
});
