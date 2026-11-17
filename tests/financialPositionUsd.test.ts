// 2026-11-17 — FINANCIAL POSITION (USD), owner decision: one consolidated reporting currency. CDF → USD at the SAVED rate (inside each account's USD), else the active Finance → Exchange Rate (marked), else
// unconverted and named (never excluded silently). Pure checks of lib/financialPosition.ts + guards on the panel and the Dashboard wiring.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { partyUsd, buildFinancialPositionUsd } from "../lib/financialPosition";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (p: string) => read(p).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");
const near = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} vs ${b}`);
const cash0 = { usd: 0, unconvertedCdf: 0, fallbackItems: 0, unconvertedItems: 0 };

describe("partyUsd: saved rate → Finance fallback → unconverted", () => {
  test("a balance whose CDF all has a saved rate is unchanged — the saved-rate USD already holds it; the Finance rate is never applied on top", () => {
    assert.deepEqual(partyUsd({ usd: -250, unconvertedCdf: 0 }, 9_999), { usd: -250, fallbackUsd: 0, fallbackCdf: 0, unconvertedCdf: 0 });
  });
  test("CDF with no saved rate is valued at the active Finance rate and reported as the fallback part (negative stays negative)", () => {
    const v = partyUsd({ usd: -100, unconvertedCdf: -2_400_000 }, 2_400); near(v.usd, -100 - 1_000); near(v.fallbackUsd, -1_000); assert.equal(v.fallbackCdf, -2_400_000); assert.equal(v.unconvertedCdf, 0);
  });
  test("no saved rate and no Finance rate (null / 0 / invalid): the CDF stays unconverted, named in unconvertedCdf, and is NOT added as 0 or guessed", () => {
    for (const fb of [null, undefined, 0, -5, NaN]) { const v = partyUsd({ usd: 40, unconvertedCdf: 500_000 }, fb as number | null); assert.deepEqual(v, { usd: 40, fallbackUsd: 0, fallbackCdf: 0, unconvertedCdf: 500_000 }); }
  });
});

describe("buildFinancialPositionUsd: assets, liabilities, net, identification", () => {
  const input = {
    financeRate: 2_400, cash: { usd: 1_500, unconvertedCdf: 0, fallbackItems: 3, unconvertedItems: 0, fallbackUsd: 125 },
    suppliers: { usd: -2_000, unconvertedCdf: -4_800_000, accounts: [{ name: "Liboi", cdf: -4_800_000 }] }, branches: { usd: -300, unconvertedCdf: 0 },
    customers: { usd: 60, unconvertedCdf: 120_000, accounts: [{ name: "Mama Z", cdf: 120_000 }] }, declarers: { usd: -10, unconvertedCdf: 0 },
    transport: { usd: -6.38, unconvertedCdf: 0, fallbackItems: 6, unconvertedItems: 0 },
  };
  test("USD rows, Total Assets = the positive categories, Total Liabilities = the negative ones, Net = their sum; fallback accounts are named", () => {
    const fp = buildFinancialPositionUsd(input); const usd = (k: string) => fp.rows.find((r) => r.key === k)!.usd;
    near(usd("suppliers"), -2_000 - 2_000); near(usd("customers"), 60 + 50); near(usd("cash"), 1_500);
    near(fp.totalAssets, 1_500 + 110); near(fp.totalLiabilities, -4_000 - 300 - 10 - 6.38); near(fp.net, fp.totalAssets + fp.totalLiabilities);
    assert.deepEqual(fp.rows.find((r) => r.key === "suppliers")!.fallbackAccounts, [{ name: "Liboi", cdf: -4_800_000 }]); assert.equal(fp.unconvertedCdf, 0); near(fp.fallbackUsd, -2_000 + 50 + 125); // party fallback + the cash book's own Finance-rate items
  });
  test("with no Finance rate the same accounts are listed as UNCONVERTED, excluded from every total, and counted — never silently dropped", () => {
    const fp = buildFinancialPositionUsd({ ...input, financeRate: null });
    near(fp.rows.find((r) => r.key === "suppliers")!.usd, -2_000); near(fp.rows.find((r) => r.key === "customers")!.usd, 60);
    assert.deepEqual(fp.rows.find((r) => r.key === "suppliers")!.unconvertedAccounts, [{ name: "Liboi", cdf: -4_800_000 }]); assert.equal(fp.unconvertedAccountCount, 2); near(fp.unconvertedCdf, -4_800_000 + 120_000);
    assert.equal(fp.fallbackUsd, 125, "only the cash book's own saved-or-Finance valuation remains");
  });
  test("rows can be absent (permissions); a negative-only position has zero assets; an all-zero position is a plain 0, never −0", () => {
    const fp = buildFinancialPositionUsd({ financeRate: 2_400, cash: cash0, suppliers: { usd: -5, unconvertedCdf: 0 } }); assert.deepEqual(fp.rows.map((r) => r.key), ["cash", "suppliers"]); assert.equal(fp.totalAssets, 0); near(fp.totalLiabilities, -5);
    const z = buildFinancialPositionUsd({ financeRate: null, cash: cash0 }); assert.ok(Object.is(z.net, 0) && Object.is(z.totalAssets, 0) && Object.is(z.totalLiabilities, 0));
  });
});

describe("wiring guards", () => {
  test("the panel is USD-only (no CDF formatter, no CDF column) and titled 'Financial Position (USD)'", () => {
    const panel = code("components/dashboard/FinancialPositionPanel.tsx");
    assert.match(read("components/dashboard/FinancialPositionPanel.tsx"), />Financial Position \(USD\)</); assert.doesNotMatch(panel, /overview\.(cash|suppliers|branches|customers|declarers)\.cdf/); assert.doesNotMatch(panel, /className="num"[^>]*>\s*<span[^>]*>\{fmtCdfCell\(r\.cdf\)/);
    for (const label of ["Total Assets (USD)", "Total Liabilities (USD)", "Net Position (USD)"]) assert.ok(read("components/dashboard/FinancialPositionPanel.tsx").includes(label), label);
  });
  test("the Dashboard overview builds the position from the SAME canonical sources as the General Report (cash historical valuation, the one Transport position, the shared party fold sums) and the Finance rate service", () => {
    const o = code("lib/dashboardOverview.ts"); assert.match(o, /buildFinancialPositionUsd\(/); assert.match(o, /getCashHistorical\(\)/); assert.match(o, /getActiveFinanceRate\(\)/); assert.match(o, /getTransportPayablePosition\(\)/);
    assert.doesNotMatch(code("lib/financialPosition.ts"), /prisma|getCurrentExchangeRate|fetch\(/, "the builder is pure — no database, no second rate source");
  });
});

import { partyManagement, managementExposureLines, MGMT_LABELS } from "../lib/financialPosition";
describe("General Report management view: accounting balance, unconverted CDF, ≈ estimate and consolidated value stay separate", () => {
  test("saved-rate USD is unchanged; the estimate applies ONLY to the CDF with no saved rate; consolidated = accounting + estimate; with no valid Finance rate nothing is estimated and the CDF stays unconverted", () => {
    const m = partyManagement({ usd: 4.13, unconvertedCdf: 34_000, accounts: [{ name: "Mama Z", cdf: 34_000 }] }, 2_350);
    near(m.accountingUsd, 4.13); assert.equal(m.unconvertedCdf, 34_000); near(m.estimatedUsd!, 34_000 / 2_350); near(m.consolidatedUsd, 4.13 + 34_000 / 2_350); assert.equal(m.stillUnconvertedCdf, 0); assert.deepEqual(m.accounts, [{ name: "Mama Z", cdf: 34_000 }]);
    for (const fb of [null, 0, undefined]) { const n = partyManagement({ usd: -7, unconvertedCdf: -500_000 }, fb as number | null); near(n.accountingUsd, -7); assert.equal(n.estimatedUsd, null); near(n.consolidatedUsd, -7); assert.equal(n.stillUnconvertedCdf, -500_000); }
    const clean = partyManagement({ usd: 10, unconvertedCdf: 0 }, 2_350); assert.equal(clean.estimatedUsd, 0); near(clean.consolidatedUsd, 10);
  });
  test("the exports' lines use the four labels, mark estimates ≈, name the accounts and say NOT CONVERTED when there is no Finance rate", () => {
    const f = { usd: (n: number) => `$${n.toFixed(2)}`, cdf: (n: number) => `${n} FC` };
    const m = { suppliers: partyManagement({ usd: -10, unconvertedCdf: -2_350, accounts: [{ name: "Liboi", cdf: -2_350 }] }, 2_350), branches: partyManagement({ usd: 0, unconvertedCdf: 0 }, 2_350), customers: partyManagement({ usd: 1, unconvertedCdf: 4_700 }, null), declarers: partyManagement({ usd: 0, unconvertedCdf: 0 }, 2_350) };
    const lines = managementExposureLines(m, ["suppliers", "customers"], f).join("\n");
    for (const l of Object.values(MGMT_LABELS)) assert.ok(lines.includes(l), l); assert.match(lines, /≈ \$-1\.00/); assert.match(lines, /accounts: Liboi -2350 FC/); assert.match(lines, /NOT CONVERTED/);
  });
  test("the on-screen card and the exports share the labels; the Accounting rows and Variance are untouched (the card sits beside, never inside, the sheet)", () => {
    const comp = read("components/reports/ManagementDashboard.tsx"); assert.match(comp, /MGMT_LABELS\.accounting/); assert.match(comp, /data-testid="gr-management-view"/); assert.match(code("lib/reports.ts"), /notes: managementExposureLines\(usd\.management/);
    assert.match(code("lib/managementSummary.ts"), /const suppliers = summary\.suppliers\.usd/);
  });
});

describe("exports carry the General Report's management view (screen = Print = PDF = Excel = CSV)", () => {
  test("every export surface renders table.notes", () => {
    assert.match(code("components/reports/ReportDocument.tsx"), /table\.notes!\.map\(/); assert.match(code("app/api/reports/[type]/pdf/route.ts"), /for \(const note of table\.notes!\)/);
    assert.match(code("app/api/reports/[type]/excel/route.ts"), /for \(const note of table\.notes!\)/); assert.match(code("app/api/reports/[type]/csv/route.ts"), /table\.notes \?\? \[\]/);
  });
});
