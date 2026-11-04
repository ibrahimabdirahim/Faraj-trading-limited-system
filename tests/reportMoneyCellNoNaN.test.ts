// 2026-11-04 — "Branches detail shows $NaN / NaN FC". Root cause: branchSettlementTable / customerBalanceTable hand over PRE-FORMATTED strings
// ("($505.05)", "(1,167,500 FC)") and ReportPreview's SimplifiedEntityTable ran Number() on them → NaN → fmtUsdCell(NaN) = "$NaN", fmtCdfCell(NaN) = "NaN FC".
// Fixed by parseReportMoney (a string amount is read back, an unusable cell shows "—"). Also pins that the General Report's Suppliers / Branches / Customers
// rows are the detailed reports' own Total USD, and that the screen renders real numbers for every row and the total.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prisma } from "../lib/db";
import { parseReportMoney } from "../lib/reportCellSort";
import { fmtUsdCell, fmtCdfCell } from "../lib/format";
import { getReportTable } from "../lib/reports";
import { getGeneralReportUsd, getManagementSummary } from "../lib/managementSummary";
import ReportPreview from "../components/reports/ReportPreview";

describe("parseReportMoney", () => {
  test("reads raw numbers and the strings fmtUsdCell / fmtCdfCell produce, keeping the sign", () => {
    for (const n of [0, 1234.5, -505.05, 7_137_500, -1_167_500]) {
      assert.equal(parseReportMoney(n), n);
      assert.ok(Math.abs(parseReportMoney(fmtUsdCell(n))! - n) < 0.006, fmtUsdCell(n));
      assert.equal(parseReportMoney(fmtCdfCell(n)), Math.round(n), fmtCdfCell(n));
    }
    assert.equal(parseReportMoney("($505.05)"), -505.05); assert.equal(parseReportMoney("(1,167,500 FC)"), -1_167_500); assert.equal(parseReportMoney("1,156,000 FC"), 1_156_000);
  });
  test("anything that is not an amount is null (shown as —), never NaN", () => {
    for (const bad of [undefined, null, "", "—", "abc", "$", "NaN", "$NaN", "NaN FC", NaN, Infinity]) assert.equal(parseReportMoney(bad as never), null, String(bad));
  });
});

let ready = false, skip = "database not reachable";
before(async () => {
  try { await prisma.$queryRaw`SELECT 1`; } catch (e) { skip = `database not reachable: ${e instanceof Error ? e.message : e}`; return; }
  if (!(/localhost|127\.0\.0\.1/.test(process.env.DATABASE_URL ?? "") && /test/i.test(process.env.DATABASE_URL ?? ""))) { skip = "not a local test database"; return; }
  ready = true;
});
after(async () => { await prisma.$disconnect(); });

const settings = { companyName: "Test Co" } as never;
const render = async (slug: string) => {
  const table = await getReportTable(slug as never, {});
  const html = renderToStaticMarkup(createElement(ReportPreview, { data: { table, settings, userName: "t", tz: "Africa/Lubumbashi" } as never, filterLabel: "" }));
  return { table, html };
};

describe("detail reports render real amounts, and the General Report rows are their totals", () => {
  for (const slug of ["branch-settlement", "customer-balance", "outstanding-balance"]) {
    test(`${slug}: no NaN anywhere; every row and the TOTAL show their real USD / CDF values`, async (t) => {
      if (!ready) return t.skip(skip);
      const { table, html } = await render(slug);
      assert.doesNotMatch(html, /NaN|undefined/, `${slug} rendered NaN/undefined`);
      const usdIdx = table.columns.findIndex((c) => c.includes("USD")), cdfIdx = table.columns.findIndex((c) => c.includes("CDF"));
      const tot = table.totals!;
      assert.ok(html.includes(fmtUsdCell(parseReportMoney(tot[usdIdx])!)), "TOTAL USD shown");
      assert.ok(html.includes(fmtCdfCell(parseReportMoney(tot[cdfIdx])!)), "TOTAL CDF shown");
      // total = sum of the rows (reconciles with the individual records)
      const sum = (i: number) => table.rows.reduce((a, r) => a + parseReportMoney(r[i])!, 0);
      assert.ok(Math.abs(sum(usdIdx) - parseReportMoney(tot[usdIdx])!) < 0.02, "USD rows add up to the total");
      assert.ok(Math.abs(sum(cdfIdx) - parseReportMoney(tot[cdfIdx])!) < 1, "CDF rows add up to the total");
    });
  }

  test("General Report Suppliers / Branches / Customers = the detailed report's Total USD (sign kept); the exports carry the same cell as the screen", async (t) => {
    if (!ready) return t.skip(skip);
    const usd = await getGeneralReportUsd(await getManagementSummary());
    const general = (await getReportTable("general", {})).rows;
    for (const [row, slug, value] of [["Suppliers", "outstanding-balance", usd.suppliers], ["Branches", "branch-settlement", usd.branches], ["Customers", "customer-balance", usd.customers]] as const) {
      const detail = await getReportTable(slug, {});
      const detailUsd = parseReportMoney(detail.totals![detail.columns.findIndex((c) => c.includes("USD"))])!;
      assert.ok(Math.abs(value - detailUsd) < 0.01, `${row}: General ${value} vs detailed total ${detailUsd}`);
      assert.equal(general.find((r) => r[0] === row)![1], fmtUsdCell(value), `${row} cell = the value the screen shows`);
    }
  });
});
