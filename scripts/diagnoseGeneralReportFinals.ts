// READ-ONLY diagnostic: prints, from the live application calculations, the detailed reports' final totals next to what the General Report
// shows for Expenses and Transport. Only SELECTs. Usage: npx tsx scripts/diagnoseGeneralReportFinals.ts
import { parseReportMoney } from "../lib/reportCellSort";
import { prisma } from "../lib/db";
import { getReportTable } from "../lib/reports";
import { getCurrentExchangeRate } from "../lib/currencySettlement";
import { convertOneWay } from "../lib/currencySettlementMath";
import { getGeneralReportUsd, getManagementSummary } from "../lib/managementSummary";
const f = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 2 });
(async () => {
  console.log("DB:", (process.env.DATABASE_URL ?? "").replace(/\/\/[^@]*@/, "//***@"));
  const rate = (await getCurrentExchangeRate())?.rate ?? null;
  console.log(`Company exchange rate (CDF per 1 USD): ${rate ?? "NONE RECORDED — CDF cannot be converted"}`);
  const ex = String((await getReportTable("company-expense", {})).totals![5]);
  const exp = { CDF: 0, USD: 0 };
  for (const p of ex.split(" · ")) { const m = /^(CDF|USD) (-?[\d,.]+)$/.exec(p.trim()); if (m) exp[m[1] as "CDF" | "USD"] = Number(m[2].replace(/,/g, "")); }
  const tr = await getReportTable("transport", {});
  // 2026-11-19: the simplified Transport Report has ONE Outstanding cell in its TOTAL row, one amount per currency ("1,015,000 FC · $60.00"; a negative in parentheses)
  const outParts = String(tr.totals![tr.columns.indexOf("Outstanding")] ?? "").split(" · "); const outPick = (re: RegExp) => { const p = outParts.find((x) => re.test(x)); return p ? parseReportMoney(p) ?? 0 : 0; };
  const out = { CDF: outPick(/FC/), USD: outPick(/\$/) };
  const g = await getGeneralReportUsd(await getManagementSummary());
  const gen = (await getReportTable("general", {})).rows;
  for (const [name, t, shown, value] of [["EXPENSES (Ending Balance)", exp, gen.find((r) => r[0] === "Expenses")![1], g.expenses], ["TRANSPORT (Outstanding)", out, gen.find((r) => r[0] === "Transport")![1], g.transport]] as const) {
    const conv = convertOneWay(t.CDF, "CDF", rate);
    console.log(`\n${name}\n  detailed report CDF ${f(t.CDF)} | USD ${f(t.USD)}\n  CDF converted to USD: ${conv === null ? "— (no rate)" : f(conv)}\n  expected combined USD: ${f(t.USD + (conv ?? 0))}\n  General Report computes ${f(value)}, row shows ${shown}  ${Math.abs(value - (t.USD + (conv ?? 0))) < 0.01 ? "✔ matches" : "✖ MISMATCH"}`);
  }
  process.exit(0);
})();
