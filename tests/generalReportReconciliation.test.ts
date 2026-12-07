// 2026-11-05 — the General Report is a summary of the detailed reports' FINAL outstanding balances: every row equals its detailed report's total (same functions, same definitions), Cash follows
// the agreed native-USD rule, stock valuations are untouched, a PENDING record never moves an approved outstanding balance, and Variance is the sum of the rows as displayed.
// Real local test DB; [test] fixtures removed after.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../lib/db";
import { getReportTable } from "../lib/reports";
import { getGeneralReportUsd, getManagementSummary, getGeneralReportExpenses } from "../lib/managementSummary";
import { getDriversOutstandingHistorical, getDrivers } from "../lib/drivers";
import { getCashHistorical } from "../lib/metrics";
import { parseReportMoney } from "../lib/reportCellSort";
import { fmtUsdCell } from "../lib/format";

let ready = false, skip = "database not reachable";
const tag = `[test] gre ${Date.now()}${Math.floor(Math.random() * 1e6)}`;
let branchId = "", customerId = "", supplierId = "", categoryId = "", declarerId = "";
const near = (a: number, b: number, m = "") => assert.ok(Math.abs(a - b) < 0.005, `${m} ${a} vs ${b}`);
const cell = async (label: string) => (await getReportTable("general", {})).rows.find((r) => r[0] === label)![1] as string;
const usdCol = (t: Awaited<ReturnType<typeof getReportTable>>) => parseReportMoney(t.totals![t.columns.findIndex((c) => c.includes("USD"))])!;

before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  branchId = (await prisma.branch.create({ data: { name: `${tag} B`, type: "branch" } as never })).id;
  customerId = (await prisma.customer.create({ data: { name: `${tag} cust` } })).id;
  supplierId = (await prisma.supplier.create({ data: { name: `${tag} sup` } })).id;
  declarerId = (await prisma.declarer.create({ data: { name: `${tag} decl` } })).id;
  categoryId = (await prisma.expenseCategory.create({ data: { name: `${tag} cat` } })).id;
  ready = true;
});
after(async () => {
  await prisma.customerPayment.deleteMany({ where: { customerId } }).catch(() => {}); await prisma.customer.deleteMany({ where: { id: customerId } }).catch(() => {});
  await prisma.branchPayment.deleteMany({ where: { branchId } }).catch(() => {}); await prisma.dailyReport.deleteMany({ where: { branchId } }).catch(() => {});
  await prisma.supplierPayment.deleteMany({ where: { supplierId } }).catch(() => {}); await prisma.supplier.deleteMany({ where: { id: supplierId } }).catch(() => {});
  await prisma.declarerPayment.deleteMany({ where: { declarerId } }).catch(() => {}); await prisma.declarer.deleteMany({ where: { id: declarerId } }).catch(() => {});
  await prisma.companyExpense.deleteMany({ where: { categoryId } }).catch(() => {}); await prisma.expenseCategory.deleteMany({ where: { id: categoryId } }).catch(() => {});
  await prisma.branch.deleteMany({ where: { id: branchId } }).catch(() => {});
  await prisma.$disconnect();
});

describe("General Report row = the detailed report's final outstanding balance", () => {
  test("Suppliers / Branches / Customers / Declarers equal their detailed reports' Total USD; Expenses and Transport equal their historical valuations; Cash is the native USD balance", async (t) => {
    if (!ready) return t.skip(skip);
    const usd = await getGeneralReportUsd(await getManagementSummary());
    for (const [slug, v] of [["outstanding-balance", usd.suppliers], ["branch-settlement", usd.branches], ["customer-balance", usd.customers], ["declarer-balance", usd.declarers]] as const) near(v, usdCol(await getReportTable(slug, {})), slug);
    near(usd.expenses, (await getGeneralReportExpenses({})).usd, "expenses"); near(usd.transport, -(await getDriversOutstandingHistorical()).usdEquivalent, "transport = −(the sum of the drivers' balances): company perspective");
    const c = await getCashHistorical(), cashReport = await getReportTable("cash", {});
    near(Number(cashReport.totals![6]), c.balance.usd, "Cash Report USD balance"); near(Number(cashReport.totals![7]), c.balance.cdf, "Cash Report CDF balance");
    if (c.missing.length > 0) near(usd.cash, Number(cashReport.totals![6]), "General Cash = native USD while any CDF is unvalued");
    // every displayed cell is the same figure the engine computed (rounded to the cent)
    for (const [label, v] of [["Suppliers", usd.suppliers], ["Branches", usd.branches], ["Customers", usd.customers], ["Declarers", usd.declarers], ["Expenses", usd.expenses], ["Cash", usd.cash], ["Transport", usd.transport], ["Central Stock", usd.centralStock], ["Declarer Stock", usd.declarerStock]] as const) assert.equal(await cell(label), fmtUsdCell(v), label);
  });

  test("Variance = the sum of the displayed rows (to the cent); no hidden totals; no NaN", async (t) => {
    if (!ready) return t.skip(skip);
    const table = await getReportTable("general", {});
    assert.doesNotMatch(JSON.stringify(table), /NaN|undefined/);
    near(parseReportMoney(table.totals![1])!, Math.round(table.rows.reduce((a, r) => a + parseReportMoney(r[1])!, 0) * 100) / 100, "Variance");
    assert.equal(table.rows.length, 9, "nine rows, nothing hidden");
  });

  test("a PENDING record never moves an approved outstanding balance: pending customer payment, branch payment, supplier payment, declarer payment and expense leave every row unchanged", async (t) => {
    if (!ready) return t.skip(skip);
    const before = await Promise.all(["Suppliers", "Branches", "Customers", "Declarers", "Expenses", "Cash", "Transport", "Central Stock", "Declarer Stock"].map(cell));
    const d = new Date(); d.setUTCDate(d.getUTCDate() - 1); d.setUTCHours(0, 0, 0, 0);
    await prisma.customerPayment.create({ data: { customerId, date: d, amountCdf: 987_654, amountUsd: 321, exchangeRate: 2_300, status: "pending", branchId } as never });
    await prisma.branchPayment.create({ data: { branchId, date: d, amountCdf: 876_543, amountUsd: 210, exchangeRate: 2_300, status: "pending", settlementDirection: "both", flowDirection: "branch_to_us" } as never });
    await prisma.supplierPayment.create({ data: { supplierId, date: d, amountCdf: 765_432, amountUsd: 109, exchangeRate: 2_300, status: "pending" } as never });
    await prisma.declarerPayment.create({ data: { declarerId, date: d, amountCdf: 654_321, amountUsd: 98, exchangeRate: 2_300, status: "pending" } as never });
    await prisma.companyExpense.create({ data: { categoryId, description: `${tag} pending`, status: "submitted", currency: "USD", amount: 12_345, date: d, exchangeRate: 2_300, affectsBranchBalance: false } as never });
    const after = await Promise.all(["Suppliers", "Branches", "Customers", "Declarers", "Expenses", "Cash", "Transport", "Central Stock", "Declarer Stock"].map(cell));
    assert.deepEqual(after, before, "approved outstanding balances are untouched by pending records");
  });
});

describe("View → General Report: the detailed reports state the USD figure the front page shows", () => {
  test("the Expenses report carries the General Report's USD equivalent in its heading (screen, print, PDF, Excel) and as a CSV note — and it is the same number (2026-11-19: the simplified Supplier Transport Report deliberately carries no heading note or extra section — its TOTAL is the authoritative net, reconciled in tests/driverOutstandingAuthoritative.test.ts)", async (t) => {
    if (!ready) return t.skip(skip);
    const exp = await getReportTable("company-expense", {});
    const expCell = await cell("Expenses");
    assert.ok(exp.subtitle!.includes(`as on the Faraj General Report: ${expCell}`), `Expenses heading ${exp.subtitle}`);
    assert.ok(exp.notes?.[0]?.includes(expCell), "the CSV (no heading) carries the same line as a Note row");
  });

  test("independent recomputation from the raw rows (no valuation helper) equals both General Report cells", async (t) => {
    if (!ready) return t.skip(skip);
    const fin = (await prisma.exchangeRate.findFirst({ orderBy: { effectiveAt: "desc" } }))?.rate ?? null;
    // Expenses: openings + approved expenses, settlement / Decrease subtract; each CDF at its own saved rate, else the active Finance rate, else left out
    let exp = 0;
    for (const o of await prisma.expenseOpeningBalance.findMany()) exp += o.currency === "USD" ? o.amount : fin ? o.amount / fin : 0;
    for (const e of await prisma.companyExpense.findMany({ where: { status: "approved" } })) {
      const eff = e.affectsBranchBalance || e.balanceEffect === "decrease" ? -e.amount : e.amount;
      exp += e.currency === "USD" ? eff : (e.exchangeRate && e.exchangeRate > 0 ? eff / e.exchangeRate : fin ? eff / fin : 0);
    }
    // Transport (owner rule 2026-11-05): the sum of the DRIVERS' balances — obligations of approved dispatches that have a Managed Driver minus approved payments, + each driver's own opening, − approved Other
    // payments; each CDF obligation at its source dispatch rate, else the Finance rate. NO-driver obligations and the company-wide opening are NOT in it.
    let trn = 0;
    for (const o of await prisma.driverOpeningBalance.findMany()) { trn += o.amountUsd; trn += fin ? o.amountCdf / fin : 0; }
    for (const x of await prisma.transport.findMany({ where: { dispatch: { status: "approved", driverId: { not: null } } }, include: { payments: true, dispatch: { select: { exchangeRate: true } } } })) {
      const out = x.amount - x.payments.filter((p) => p.status === "approved").reduce((a, p) => a + p.amount, 0);
      const sr = x.dispatch ? x.dispatch.exchangeRate : null;
      trn += x.currency === "USD" ? out : (sr && sr > 0 ? out / sr : fin ? out / fin : 0);
    }
    for (const d of await prisma.driverPayment.findMany({ where: { status: "approved" } })) trn -= d.currency === "USD" ? d.amount : fin ? d.amount / fin : 0;
    const eng = await getGeneralReportUsd(await getManagementSummary());
    near(eng.expenses, exp, "General Report Expenses = the raw-row recomputation"); near(eng.transport, -trn, "General Report Transport = −(the raw-row recomputation of the drivers' sum): company perspective");
    assert.equal(await cell("Expenses"), fmtUsdCell(exp)); assert.equal(await cell("Transport"), fmtUsdCell(-trn));
  });
});

// ---- both currencies are consolidated: the currency chosen on the original form never decides inclusion ----
describe("consolidated USD equivalent — USD and CDF records are both counted, once, by hand calculation", () => {
  const yesterday = () => { const d = new Date(); d.setUTCDate(d.getUTCDate() - 1); d.setUTCHours(0, 0, 0, 0); return d; };
  const fixtures: { driverId: string; dispatchId: string } = { driverId: "", dispatchId: "" };
  after(async () => {
    await prisma.driverPayment.deleteMany({ where: { driverId: fixtures.driverId } }).catch(() => {}); await prisma.transportPayment.deleteMany({ where: { transport: { transporterName: tag } } }).catch(() => {});
    await prisma.transport.deleteMany({ where: { transporterName: tag } }).catch(() => {}); await prisma.declarerDispatch.deleteMany({ where: { driverName: tag } }).catch(() => {});
    await prisma.expenseOpeningBalance.deleteMany({ where: { categoryId } }).catch(() => {}); await prisma.transportOpeningBalance.deleteMany({ where: { amount: 5_000, currency: "USD" } }).catch(() => {}); await prisma.driverOpeningBalance.deleteMany({ where: { driverId: fixtures.driverId } }).catch(() => {}); await prisma.driver.deleteMany({ where: { id: fixtures.driverId } }).catch(() => {});
  });

  test("Expenses: USD + CDF openings, general + settlement, increase + decrease, pending/rejected excluded, each CDF at its own saved rate (opening via the Finance rate)", async (t) => {
    if (!ready) return t.skip(skip);
    const fin = (await prisma.exchangeRate.findFirst({ orderBy: { effectiveAt: "desc" } }))?.rate ?? null;
    const base = await getGeneralReportExpenses({}); const d = yesterday();
    await prisma.expenseOpeningBalance.create({ data: { categoryId, currency: "USD", amount: 100, effectiveDate: d } });
    await prisma.expenseOpeningBalance.create({ data: { categoryId, currency: "CDF", amount: 230_000, effectiveDate: d } });
    const mk = (n: string, o: object) => prisma.companyExpense.create({ data: { description: `${tag} ${n}`, categoryId, status: "approved", date: d, affectsBranchBalance: false, ...o } as never });
    await mk("usd-general", { currency: "USD", amount: 40 });                                                    // +40
    await mk("cdf-general", { currency: "CDF", amount: 23_000, exchangeRate: 2_300 });                            // +10
    await mk("usd-settlement", { currency: "USD", amount: 5, affectsBranchBalance: true, branchId, exchangeRate: 2_300 }); // −5
    await mk("cdf-settlement", { currency: "CDF", amount: 4_600, affectsBranchBalance: true, branchId, exchangeRate: 2_300 }); // −2
    await mk("cdf-decrease", { currency: "CDF", amount: 2_300, balanceEffect: "decrease", exchangeRate: 2_300 }); // −1
    for (const status of ["draft", "submitted", "rejected", "cancelled"]) await mk(status, { status, currency: "USD", amount: 7_777 });
    const g = await getGeneralReportExpenses({});
    near(g.usd - base.usd, 100 + 40 + 10 - 5 - 2 - 1 + (fin ? 230_000 / fin : 0), "consolidated delta");
    assert.equal(g.unconvertedCdf - base.unconvertedCdf, fin ? 0 : 230_000, "without any Finance rate the CDF opening is disclosed as unconverted, never guessed");
    assert.equal(g.balance.CDF - base.balance.CDF, 230_000 + 23_000 - 4_600 - 2_300, "native CDF balance"); assert.equal(g.balance.USD - base.balance.USD, 100 + 40 - 5, "native USD balance");
    assert.ok(Number.isFinite(g.usd));
  });

  test("Transport (owner rule 2026-11-05): General Report = the SUM OF THE DRIVERS' balances — obligations − approved payments − approved Other + the driver's opening; no-driver obligations and the company opening are reported SEPARATELY", async (t) => {
    if (!ready) return t.skip(skip);
    const fin = (await prisma.exchangeRate.findFirst({ orderBy: { effectiveAt: "desc" } }))?.rate ?? null;
    const base = await getDriversOutstandingHistorical(); const d = yesterday();
    fixtures.driverId = (await prisma.driver.create({ data: { name: `${tag} drv`, driverNo: `T-${Date.now()}` } })).id;
    const dispatch = await prisma.declarerDispatch.create({ data: { declarerId, driverId: fixtures.driverId, driverName: tag, date: d, status: "approved", locked: true, exchangeRate: 2_300 } as never }); fixtures.dispatchId = dispatch.id;
    const ob = (amount: number, currency: string, withDispatch = true) => prisma.transport.create({ data: { transporterName: tag, amount, currency, date: d, ...(withDispatch ? { dispatchId: dispatch.id } : {}) } });
    const pay = (transportId: string, amount: number, currency: string, status: string) => prisma.transportPayment.create({ data: { transportId, amount, currency, date: d, status } as never });
    const cdf = await ob(23_000, "CDF"), usd = await ob(100, "USD"), zero = await ob(50, "USD"), credit = await ob(10, "USD");
    await pay(cdf.id, 4_600, "CDF", "approved"); await pay(cdf.id, 9_999, "CDF", "pending");                       // CDF outstanding 18,400 → 8.00 USD at 2,300
    await pay(usd.id, 30, "USD", "approved"); await pay(usd.id, 500, "USD", "pending");                              // USD outstanding 70
    await pay(zero.id, 50, "USD", "approved");                                                                         // settled: 0
    await pay(credit.id, 25, "USD", "approved");                                                                       // overpaid: −15 (driver credit, never capped at 0)
    await prisma.driverPayment.create({ data: { driverId: fixtures.driverId, amount: 7, currency: "USD", date: d, method: "Cash", status: "approved", appliedToOutstanding: 7, excessOwed: 0 } as never });
    await prisma.driverPayment.create({ data: { driverId: fixtures.driverId, amount: 2_350, currency: "CDF", date: d, method: "Cash", status: "approved", appliedToOutstanding: 2_350, excessOwed: 0 } as never });
    await prisma.driverPayment.create({ data: { driverId: fixtures.driverId, amount: 9_999, currency: "USD", date: d, method: "Cash", status: "pending", appliedToOutstanding: 0, excessOwed: 0 } as never }); // pending Other: ignored
    await prisma.driverOpeningBalance.create({ data: { driverId: fixtures.driverId, amountUsd: 20, amountCdf: 4_600, effectiveDate: d } as never });   // the driver's own opening: INCLUDED
    await ob(9_000, "USD", false);                                                                                        // NO driver: excluded from the General Report, listed separately
    await prisma.transportOpeningBalance.create({ data: { currency: "USD", amount: 5_000, effectiveDate: d } as never }); // company-wide opening: excluded, listed separately
    const h = await getDriversOutstandingHistorical();
    near(h.usdEquivalent - base.usdEquivalent, 8 + 70 + 0 - 15 - 7 + 20 - (fin ? 2_350 / fin : 0) + (fin ? 4_600 / fin : 0), "consolidated delta: obligations + opening − Other (opening and Other CDF have no source rate, so they use the Finance rate)");
    assert.equal(h.outstanding.USD - base.outstanding.USD, 70 + 0 - 15 - 7 + 20, "native USD: positive + zero + negative credit − Other USD + opening USD (the 9,000 no-driver obligation and the 5,000 company opening are NOT in it)");
    assert.equal(h.outstanding.CDF - base.outstanding.CDF, 18_400 - 2_350 + 4_600, "native CDF");
    assert.equal(h.unconvertedCdf - base.unconvertedCdf, fin ? 0 : -2_350 + 4_600, "no Finance rate → the opening / Other CDF is disclosed as unconverted");
    assert.ok(!h.fallback.some((x) => x.cdf === 18_400), "the driver's obligation used its own dispatch rate, not the Finance rate");
    assert.equal(h.separate.unassigned.USD - base.separate.unassigned.USD, 9_000, "the no-driver obligation is reported separately"); assert.equal(h.separate.companyOpening.USD - base.separate.companyOpening.USD, 5_000, "the company opening is reported separately");
    // the Drivers List says exactly the same: this driver's balance = its row there
    const row = (await getDrivers({ withTransport: true })).find((x) => x.id === fixtures.driverId)!;
    assert.equal(row.transport.find((x) => x.currency === "USD")!.outstanding, 70 + 0 - 15 - 7 + 20); assert.equal(row.transport.find((x) => x.currency === "CDF")!.outstanding, 18_400 - 2_350 + 4_600);
    assert.equal(await cell("Transport"), fmtUsdCell(-h.usdEquivalent), "company perspective: the NEGATIVE of the drivers' sum");
  });
});

describe("reconcileGeneralReport diagnostic is strictly read-only", () => {
  test("no write call anywhere; raw SQL is SELECT-only; a missing migration or old deployed code stops the run; credentials are never printed", async () => {
    const fs = await import("node:fs");
    for (const f of ["../scripts/reconcileGeneralReport.ts", "../lib/drivers.ts", "../scripts/traceTransportOutstanding.ts"]) {
      const code = fs.readFileSync(new URL(f, import.meta.url), "utf8");
      assert.doesNotMatch(code, /\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(|\$executeRaw|\$queryRawUnsafe|\$transaction|migrate (deploy|dev|reset)/i, `${f} is read-only`);
      for (const q of code.matchAll(/\$queryRaw<[^`]*>`([^`]*)`/g)) assert.match(q[1].trim(), /^SELECT\b/i, `${f}: every raw query is a plain SELECT`);
    }
    const src = fs.readFileSync(new URL("../scripts/reconcileGeneralReport.ts", import.meta.url), "utf8");
    assert.doesNotMatch(src, /console\.log\([^)]*process\.env\.DATABASE_URL/, "the connection string itself is never printed — only host and database name");
    assert.match(src, /credentials never printed/); assert.match(src, /process\.exit\(2\)/, "missing migration → stop"); assert.match(src, /process\.exit\(3\)/, "deployed code behind → stop");
    assert.match(src, /20261104090000_cash_historical_rates/); assert.match(src, /20261105090000_customer_sale_branch/);
  });
});

describe("reconcileGeneralReport loads under plain `npx tsx` in production (no `server-only` package there)", () => {
  test("lib/reports.ts is loaded dynamically behind an in-process shim; a load failure is exit 4 (not proof of an old deployment); only an absent valuation function is exit 3; nothing is written to node_modules", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync(new URL("../scripts/reconcileGeneralReport.ts", import.meta.url), "utf8");
    assert.doesNotMatch(src, /^import .*lib\/reports|^import .*\.\.\/lib\/reports"/m, "no static import of the server-only report layer");
    assert.match(src, /request === "server-only" \? \{\}/, "the marker is answered in-process");
    assert.doesNotMatch(src, /writeFileSync|mkdirSync|appendFileSync|copyFileSync/, "no file is written to satisfy the marker");
    const behind = src.slice(src.indexOf("Evidence 1"), src.indexOf("(b) Load the report layer"));
    assert.match(behind, /process\.exit\(3\)/); assert.match(behind, /getExpenseEndingBalanceBreakdown/); assert.match(behind, /RENDER_GIT_COMMIT/);
    const load = src.slice(src.indexOf("(b) Load the report layer"), src.indexOf("const finRow"));
    assert.doesNotMatch(load, /process\.exit\(3\)/, "a loading failure is never reported as an outdated deployment");
    assert.match(src, /process\.exit\(4\)/);
  });
  test("the modules the proof and the independent recomputation use carry no `server-only` marker", async () => {
    const fs = await import("node:fs");
    for (const f of ["expenses", "transport", "rateResolution", "reportCellSort", "drivers", "managementSummary"]) assert.doesNotMatch(fs.readFileSync(new URL(`../lib/${f}.ts`, import.meta.url), "utf8"), /^import "server-only"/m, f);
  });
});

describe("deployed-code verification (RENDER_GIT_COMMIT) — four distinct outcomes, never inferred from an import error", () => {
  test("classifyDeployedCommit: current / older / unknown commit / no metadata", async () => {
    const { classifyDeployedCommit, CALC_PRESENT_COMMITS, CALC_ABSENT_COMMITS } = await import("../lib/deployVersion");
    assert.equal(classifyDeployedCommit("2ae7f4b24dfa58a2020fabbab723c65b44012878").verdict, "current");
    assert.equal(classifyDeployedCommit("9e99356fc4fc68956fd9ceb1e76d353ec3520577").verdict, "current");
    assert.equal(classifyDeployedCommit("39be7ae7864df3efdf07c899a651fce091cee11d").verdict, "older");
    assert.equal(classifyDeployedCommit("1234567890abcdef1234567890abcdef12345678").verdict, "unknown-commit", "an unlisted SHA is never called older");
    for (const v of [undefined, null, "", "   ", "not-a-sha", "abc"]) { const r = classifyDeployedCommit(v as string | undefined); assert.equal(r.verdict, "no-metadata"); assert.equal(r.sha, null); }
    assert.equal(CALC_PRESENT_COMMITS.filter((c) => CALC_ABSENT_COMMITS.includes(c)).length, 0, "no commit is in both lists");
  });
  test("the lists match git history: every 'present' commit has the valuation functions, no 'absent' one does", async () => {
    const { execFileSync } = await import("node:child_process"); const { CALC_PRESENT_COMMITS, CALC_ABSENT_COMMITS } = await import("../lib/deployVersion");
    const has = (c: string) => { try { return execFileSync("git", ["show", `${c}:lib/transport.ts`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).includes("getTransportOutstandingHistorical"); } catch { return null; } };
    for (const c of CALC_PRESENT_COMMITS) { const r = has(c); if (r !== null) assert.equal(r, true, c); }
    for (const c of CALC_ABSENT_COMMITS) { const r = has(c); if (r !== null) assert.equal(r, false, c); }
  });
  test("the script wires the verdicts: older → exit 3; unknown / unverifiable → continues; a genuine difference → exit 1", async () => {
    const fs = await import("node:fs"); const src = fs.readFileSync(new URL("../scripts/reconcileGeneralReport.ts", import.meta.url), "utf8");
    assert.match(src, /process\.env\.RENDER_GIT_COMMIT/); assert.match(src, /VERIFIED OLDER/); assert.match(src, /VERIFIED CURRENT/); assert.match(src, /NO METADATA/); assert.match(src, /UNKNOWN COMMIT/);
    assert.match(src, /NOT evidence of an old deployment/);
    assert.match(src, /dv\.verdict === "older" \|\| fnState === "absent" \? "OLDER"/, "only verified-older evidence reaches exit 3");
    assert.match(src, /process\.exit\(bad \? 1 : 0\)/, "genuine differences exit non-zero");
  });
  test("run end-to-end against the test DB: current → exit 0; older SHA → exit 3; no metadata → still reconciles (exit 0) and says so", async (t) => {
    if (!ready) return t.skip(skip);
    const { spawnSync } = await import("node:child_process");
    const run = (sha: string | null) => { const env = { ...process.env }; delete env.RENDER_GIT_COMMIT; if (sha) env.RENDER_GIT_COMMIT = sha; return spawnSync("npx", ["tsx", "scripts/reconcileGeneralReport.ts"], { cwd: process.cwd(), env, encoding: "utf8", timeout: 120_000 }); };
    const cur = run("2ae7f4b24dfa58a2020fabbab723c65b44012878"); assert.equal(cur.status, 0, cur.stdout + cur.stderr); assert.match(cur.stdout, /VERIFIED CURRENT/);
    const old = run("39be7ae7864df3efdf07c899a651fce091cee11d"); assert.equal(old.status, 3); assert.match(old.stdout, /VERIFIED OLDER/); assert.doesNotMatch(old.stdout, /=== EXPENSES/, "stops before reading figures");
    const none = run(null); assert.equal(none.status, 0, none.stdout + none.stderr); assert.match(none.stdout, /NO METADATA/); assert.match(none.stdout, /valuation code PRESENT; deployed commit not established/); assert.doesNotMatch(none.stdout + none.stderr, /postgres(ql)?:\/\//, "no connection string in the output");
  });
});

describe("Transport: the General Report is the sum of the drivers; no-driver obligations are named separately", () => {
  test("every driver's balance sums to the General Report basis exactly; the no-driver outstanding is listed (and in the Transport Report note) but never added", async (t) => {
    if (!ready) return t.skip(skip);
    const { getTransportPayableRows } = await import("../lib/transport");
    const drivers = await getDrivers({ withTransport: true }), h = await getDriversOutstandingHistorical();
    for (const c of ["CDF", "USD"] as const) near(drivers.reduce((a, d) => a + (d.transport.find((x) => x.currency === c)?.outstanding ?? 0), 0), h.outstanding[c], `Drivers List sum = General Report basis (${c})`);
    assert.equal(h.driverCount, drivers.length);
    const rows = await getTransportPayableRows(); const none = rows.filter((r) => !r.driverId && r.outstanding !== 0);
    near(h.separate.unassigned.CDF, none.filter((r) => r.currency === "CDF").reduce((a, r) => a + r.outstanding, 0)); near(h.separate.unassigned.USD, none.filter((r) => r.currency === "USD").reduce((a, r) => a + r.outstanding, 0));
    // 2026-11-19: the simplified Transport Report lists the no-driver obligations as ordinary rows (no explanatory note) and excludes them from its authoritative TOTAL
    const table = await getReportTable("transport", {});
    for (const r of none) assert.ok(table.rows.some((x) => x[1] === `TR-${1000 + r.seq}`), `${r.seq} is listed`);
    assert.equal(table.notes, undefined, "no explanatory notes on the simplified report");
    assert.equal(await cell("Transport"), fmtUsdCell(-h.usdEquivalent), "company perspective: the NEGATIVE of the drivers' sum");
  });
});

describe("driver opening balances ARE part of the driver's balance, the Drivers List and the General Report (2026-11-05); the company-wide opening is not", () => {
  const ids: string[] = [];
  after(async () => { await prisma.driverOpeningBalance.deleteMany({ where: { driverId: { in: ids } } }).catch(() => {}); await prisma.driver.deleteMany({ where: { id: { in: ids } } }).catch(() => {}); });
  test("a driver opening of 230,000 CDF + 40 USD moves the General Report by 40 + 230,000 ÷ the Finance rate, and shows on that driver's row", async (t) => {
    if (!ready) return t.skip(skip);
    const fin = (await prisma.exchangeRate.findFirst({ orderBy: { effectiveAt: "desc" } }))?.rate ?? null;
    const before = await getDriversOutstandingHistorical();
    const drv = await prisma.driver.create({ data: { name: `${tag} drvOpen`, driverNo: `O-${Date.now()}` } }); ids.push(drv.id);
    await prisma.driverOpeningBalance.create({ data: { driverId: drv.id, amountCdf: 230_000, amountUsd: 40, effectiveDate: new Date("2026-09-15T00:00:00Z") } });
    const after2 = await getDriversOutstandingHistorical();
    near(after2.usdEquivalent - before.usdEquivalent, 40 + (fin ? 230_000 / fin : 0), "40 USD + the CDF opening at the Finance rate (an opening stores no rate)");
    assert.equal(after2.outstanding.CDF - before.outstanding.CDF, 230_000); assert.equal(after2.outstanding.USD - before.outstanding.USD, 40);
    assert.ok(fin ? after2.fallback.some((x) => x.kind === "opening" && x.cdf >= 230_000) : after2.missing.some((x) => x.kind === "opening"), "valued at the labelled Finance fallback, or disclosed as unconverted — never guessed");
    const row = (await getDrivers({ withTransport: true })).find((x) => x.id === drv.id)!;
    assert.equal(row.transport.find((x) => x.currency === "CDF")!.outstanding, 230_000); assert.equal(row.transport.find((x) => x.currency === "USD")!.outstanding, 40);
    assert.equal(await cell("Transport"), fmtUsdCell(-after2.usdEquivalent), "company perspective");
  });
});

describe("traceTransportOutstanding diagnostic — read-only, ties the drivers' balances to the General Report", () => {
  test("no write call, no raw SQL, credentials never printed, exits 1 when the General Report is not the sum of the drivers", async () => {
    const fs = await import("node:fs"); const src = fs.readFileSync(new URL("../scripts/traceTransportOutstanding.ts", import.meta.url), "utf8");
    assert.doesNotMatch(src, /\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(|\$executeRaw|\$queryRaw|\$transaction|migrate (deploy|dev|reset)/i);
    assert.doesNotMatch(src, /console\.log\([^)]*process\.env\.DATABASE_URL/); assert.match(src, /credentials never printed/);
    assert.match(src, /process\.exit\(ok \? 0 : 1\)/); assert.match(src, /NO DRIVER ASSIGNED/); assert.match(src, /getDriversOutstandingHistorical/); assert.match(src, /REPORTED SEPARATELY/);
  });
  test("end-to-end on the test DB: exit 0 and the General Report Transport equals the Drivers List sum", async (t) => {
    if (!ready) return t.skip(skip);
    const { spawnSync } = await import("node:child_process");
    const r = spawnSync("npx", ["tsx", "scripts/traceTransportOutstanding.ts"], { cwd: process.cwd(), encoding: "utf8", timeout: 120_000 });
    assert.equal(r.status, 0, r.stdout + r.stderr); assert.match(r.stdout, /equals the sum of the drivers' balances/); assert.doesNotMatch(r.stdout + r.stderr, /postgres(ql)?:\/\//);
  });
});

describe("sign convention — the Drivers List is the DRIVER's perspective, the General Report is the COMPANY's: General Transport = −(sum of the drivers' balances)", () => {
  test("pure: a driver credit becomes a positive amount, a driver Faraj owes becomes negative, zero stays 0 (never −0), and it is not an absolute value", async () => {
    const { generalReportTransportUsd, generalReportTransportUnconvertedCdf } = await import("../lib/drivers");
    near(generalReportTransportUsd({ usdEquivalent: -240_000 / 2_350 }), 240_000 / 2_350, "Ally −240,000 FC at 2,350 → +102.13 liability-side credit");
    near(generalReportTransportUsd({ usdEquivalent: 100 }), -100, "+100 owed to the driver → −100");
    assert.ok(Object.is(generalReportTransportUsd({ usdEquivalent: 0 }), 0) && Object.is(generalReportTransportUnconvertedCdf({ unconvertedCdf: 0 }), 0), "zero is +0, not −0");
    near(generalReportTransportUsd({ usdEquivalent: -50 + 120 }), -70, "mixed drivers net first (−50 credit + 120 owed = +70 → −70), not per-driver absolutes");
  });

  const ids: string[] = [], dispatchIds: string[] = [];
  after(async () => {
    await prisma.driverPayment.deleteMany({ where: { driverId: { in: ids } } }).catch(() => {}); await prisma.transportPayment.deleteMany({ where: { transport: { transporterName: tag + " sign" } } }).catch(() => {});
    await prisma.transport.deleteMany({ where: { transporterName: tag + " sign" } }).catch(() => {}); await prisma.declarerDispatch.deleteMany({ where: { id: { in: dispatchIds } } }).catch(() => {});
    await prisma.driverOpeningBalance.deleteMany({ where: { driverId: { in: ids } } }).catch(() => {}); await prisma.driver.deleteMany({ where: { id: { in: ids } } }).catch(() => {});
  });

  test("Ally (credit −240,000 FC) + Ben (owed USD 100 with a 30 USD payment and a 5 USD Other) + Cleo (zero): the Drivers List keeps its signs, the General Report is −(the sum)", async (t) => {
    if (!ready) return t.skip(skip);
    const fin = (await prisma.exchangeRate.findFirst({ orderBy: { effectiveAt: "desc" } }))?.rate ?? null;
    const base = await getDriversOutstandingHistorical(); const baseCell = await getGeneralReportUsd(await getManagementSummary()); const d = new Date(); d.setUTCDate(d.getUTCDate() - 1); d.setUTCHours(0, 0, 0, 0);
    const mk = async (n: string) => { const x = await prisma.driver.create({ data: { name: `${tag} ${n}`, driverNo: `S-${n}-${Date.now()}` } }); ids.push(x.id); return x.id; };
    const ally = await mk("Ally"), ben = await mk("Ben"), cleo = await mk("Cleo");
    // Ally: nothing owed, an approved Other payment of 240,000 CDF → balance −240,000 FC (overpaid — driver credit)
    await prisma.driverPayment.create({ data: { driverId: ally, amount: 240_000, currency: "CDF", date: d, method: "Cash", status: "approved", appliedToOutstanding: 0, excessOwed: 240_000 } as never });
    // Ben: a USD 100 obligation on his dispatch, 30 paid, a 5 USD Other payment → 100 − 30 − 5 = +65 owed to him
    const disp = await prisma.declarerDispatch.create({ data: { declarerId, driverId: ben, driverName: tag, date: d, status: "approved", locked: true, exchangeRate: 2_300 } as never }); dispatchIds.push(disp.id);
    const ob = await prisma.transport.create({ data: { transporterName: tag + " sign", amount: 100, currency: "USD", date: d, dispatchId: disp.id } });
    await prisma.transportPayment.create({ data: { transportId: ob.id, amount: 30, currency: "USD", date: d, status: "approved" } as never });
    await prisma.driverPayment.create({ data: { driverId: ben, amount: 5, currency: "USD", date: d, method: "Cash", status: "approved", appliedToOutstanding: 5, excessOwed: 0 } as never });
    // Cleo: a 40 USD obligation fully paid → 0
    const dispC = await prisma.declarerDispatch.create({ data: { declarerId, driverId: cleo, driverName: tag, date: d, status: "approved", locked: true, exchangeRate: 2_300 } as never }); dispatchIds.push(dispC.id);
    const obC = await prisma.transport.create({ data: { transporterName: tag + " sign", amount: 40, currency: "USD", date: d, dispatchId: dispC.id } });
    await prisma.transportPayment.create({ data: { transportId: obC.id, amount: 40, currency: "USD", date: d, status: "approved" } as never });

    const list = await getDrivers({ withTransport: true }); const bal = (id: string, c: string) => list.find((x) => x.id === id)!.transport.find((x) => x.currency === c)?.outstanding ?? 0;
    assert.equal(bal(ally, "CDF"), -240_000, "Drivers List: Ally is −240,000 FC (driver credit) — UNCHANGED sign"); assert.equal(bal(ben, "USD"), 65, "Drivers List: Ben is +65 USD owed"); assert.equal(bal(cleo, "USD"), 0);
    const h = await getDriversOutstandingHistorical();
    near(h.usdEquivalent - base.usdEquivalent, -240_000 / (fin ?? Infinity) + 65, "drivers' perspective: −240,000 FC ÷ rate + 65 USD (an Other payment has no source rate → the Finance fallback)");
    const usd = await getGeneralReportUsd(await getManagementSummary());
    near(usd.transport - baseCell.transport, 240_000 / (fin ?? Infinity) - 65, "General Report (company perspective): Ally's credit is POSITIVE (+240,000 ÷ rate), Ben's debt NEGATIVE (−65)");
    assert.equal(await cell("Transport"), fmtUsdCell(usd.transport)); near(usd.transport, -h.usdEquivalent, "= −(the sum of the drivers)");
    if (!fin) assert.equal(h.unconvertedCdf - base.unconvertedCdf, -240_000, "no Finance rate → the credit is disclosed as unconverted, never guessed");
  });
});
