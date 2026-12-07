// READ ONLY. Do the financial reports and dashboard sources agree with each other and with the records behind them? The connection is opened with default_transaction_read_only,
// so Postgres refuses any write. It reports differences and corrects nothing.  Run:  npx tsx scripts/reconcileFinancialReportsReadonly.ts
import "@prisma/client"; // loads .env

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  process.env.DATABASE_URL = `${url}${url.includes("?") ? "&" : "?"}options=-c%20default_transaction_read_only%3Don`;
  const { prisma } = await import("../lib/db");
  const M = await import("../lib/metrics");
  const { getBranchStatement } = await import("../lib/statementBuilders");
  const { getManagementSummary } = await import("../lib/managementSummary");
  const { getTransportOutstandingFourWay } = await import("../lib/transportReconciliation");
  const results: { check: string; result: string; detail: string }[] = [];
  const check = (name: string, problems: string[], detail = "") => results.push({ check: name, result: problems.length ? "DIFFERS" : "agrees", detail: problems.length ? problems.slice(0, 5).join(" · ") : detail });
  const differ = (label: string, a: number, b: number) => (Math.abs(a - b) > 0.5 ? [`${label}: ${a} vs ${b}`] : []);
  try {
    const ro = await prisma.$queryRaw<{ ro: string }[]>`SELECT current_setting('transaction_read_only') AS ro`;
    if (ro[0]?.ro !== "on") throw new Error("The connection is not read-only — stopping.");

    const [summary, available, atHand, branches] = await Promise.all([getManagementSummary(), M.getAvailableCash(), M.getCashAtHand(), M.getBranchesWithGoodsBalances()]);
    check("Cash: General Report = Available Cash = cash ledger closing balance", [
      ...differ("CDF report/available", summary.cash.cdf, available.cdf), ...differ("USD report/available", summary.cash.usd, available.usd),
      ...differ("CDF available/ledger", available.cdf, atHand.cdf), ...differ("USD available/ledger", available.usd, atHand.usd),
    ], `CDF ${available.cdf}, USD ${available.usd}`);

    const branchProblems: string[] = [];
    for (const b of branches) {
      const only = await M.getBranchGoodsBalanceOnly(b.id);
      const statement = (await getBranchStatement({ branchId: b.id, from: new Date("2000-01-01"), to: new Date("2100-01-01"), currency: "CDF" }))?.statements[0];
      branchProblems.push(...differ(`${b.name} list/balance`, b.balanceCdf, only.balanceCdf));
      if (statement) branchProblems.push(...differ(`${b.name} list/statement`, b.balanceCdf, statement.closingBalance));
    }
    branchProblems.push(...differ("General Report CDF/branch list", summary.branches.cdf, branches.reduce((a, b) => a + b.balanceCdf, 0)));
    check("Branches: list = balance = statement = General Report (CDF)", branchProblems, `${branches.length} branches`);

    const transport = await getTransportOutstandingFourWay();
    check("Transport: driver balances = Dashboard = General Report = report total", transport.allMatch ? [] : transport.rows.filter((r) => !r.matchesDriverOutstanding).map((r) => `${r.location}: ${r.cdf} CDF / ${r.usd} USD`));

    // Payment ↔ charge expense: each approved payment with a charge has exactly one approved expense of that amount, and no charge expense outlives its payment.
    const approved = { status: "approved" };
    const sources: Record<string, { id: string; charges: number }[]> = {
      supplierPayment: await prisma.supplierPayment.findMany({ where: { ...approved, kind: "payment" }, select: { id: true, charges: true } }),
      declarerPayment: await prisma.declarerPayment.findMany({ where: approved, select: { id: true, charges: true } }),
      transportPayment: await prisma.transportPayment.findMany({ where: approved, select: { id: true, charges: true } }),
      driverPayment: await prisma.driverPayment.findMany({ where: approved, select: { id: true, charges: true } }),
      branchPayment: await prisma.branchPayment.findMany({ where: approved, select: { id: true, charges: true } }),
      branchCashGiven: await prisma.branchCashGiven.findMany({ where: approved, select: { id: true, charges: true } }),
      branchToBranchPayment: await prisma.branchToBranchPayment.findMany({ where: approved, select: { id: true, charges: true } }),
    };
    const expenses = await prisma.companyExpense.findMany({ where: { ...approved, sourceType: { in: Object.keys(sources) } }, select: { sourceType: true, sourceId: true, amount: true } });
    const booked = new Map(expenses.map((e) => [`${e.sourceType}:${e.sourceId}`, e.amount]));
    const missing: string[] = [], known = new Set<string>();
    let withCharge = 0;
    for (const [type, rows] of Object.entries(sources)) for (const p of rows) {
      if (!(p.charges > 0)) continue;
      withCharge++; known.add(`${type}:${p.id}`);
      const amount = booked.get(`${type}:${p.id}`);
      if (amount === undefined) missing.push(`${type} ${p.id}: no charge expense`); else missing.push(...differ(`${type} ${p.id} charge`, p.charges, amount));
    }
    check("Charges: every approved payment with a charge has its expense", missing, `${withCharge} payments with a charge`);
    check("Charges: no approved charge expense without an approved payment", expenses.filter((e) => !known.has(`${e.sourceType}:${e.sourceId}`)).map((e) => `${e.sourceType} ${e.sourceId}: ${e.amount}`), `${expenses.length} charge expenses`);

    console.table(results);
    if (results.some((r) => r.result === "DIFFERS")) process.exitCode = 2;
  } finally {
    await prisma.$disconnect();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
