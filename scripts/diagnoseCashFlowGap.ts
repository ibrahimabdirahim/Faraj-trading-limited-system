// Read-only diagnostic for the "Audit Log shows Sept 17, Cash Flow stops at Sept 15" production
// investigation (2026-09-17). Answers ONE question, decisively: is there an APPROVED Cash-Flow-
// eligible transaction dated 2026-09-16 or 2026-09-17 that getCashLedger (lib/metrics.ts) is
// failing to include? Checks exactly the 7 sources getCashLedger reads — no others (in
// particular, NOT BranchGoodsDispatch, which is a stock/goods-debt movement, never a cash
// movement, and was never one of getCashLedger's sources — see that file's own header comment).
//
// READ-ONLY. Never writes, never deletes. Point DATABASE_URL at whichever database you want to
// check before running — this script never assumes which one it's connected to; run it against
// production yourself if you want production's real answer, since this AI session has no
// production access. No customer/supplier/declarer/branch NAMES are printed — counts, dates, and
// totals only.
//
// Run with: npx tsx scripts/diagnoseCashFlowGap.ts
import { PrismaClient } from "@prisma/client";
import { fmtDateInput } from "../lib/format";

const prisma = new PrismaClient();

const SEPT_16 = { gte: new Date("2026-09-16T00:00:00.000Z"), lt: new Date("2026-09-17T00:00:00.000Z") };
const SEPT_17 = { gte: new Date("2026-09-17T00:00:00.000Z"), lt: new Date("2026-09-18T00:00:00.000Z") };

async function main() {
  console.log("=".repeat(78));
  console.log("CASH FLOW GAP DIAGNOSTIC — read-only, no writes");
  console.log("=".repeat(78));

  // ---- 1. Latest approved business date + count, per source (all-time) ----
  console.log("\n--- 1. Latest APPROVED business date per Cash Flow source (all-time) ---\n");

  const latest = async (label: string, latestDate: Date | null, count: number) => {
    console.log(`${label.padEnd(20)} latest=${latestDate ? fmtDateInput(latestDate) : "(none)"}  approved_count=${count}`);
  };

  {
    const rows = await prisma.dailyReport.findMany({ where: { status: "approved", deletedAt: null }, select: { date: true }, orderBy: { date: "desc" }, take: 1 });
    const count = await prisma.dailyReport.count({ where: { status: "approved", deletedAt: null } });
    await latest("DailyReport", rows[0]?.date ?? null, count);
  }
  {
    const rows = await prisma.supplierPayment.findMany({ where: { status: "approved" }, select: { date: true }, orderBy: { date: "desc" }, take: 1 });
    const count = await prisma.supplierPayment.count({ where: { status: "approved" } });
    await latest("SupplierPayment", rows[0]?.date ?? null, count);
  }
  {
    const rows = await prisma.branchPayment.findMany({ where: { status: "approved" }, select: { date: true }, orderBy: { date: "desc" }, take: 1 });
    const count = await prisma.branchPayment.count({ where: { status: "approved" } });
    await latest("BranchPayment", rows[0]?.date ?? null, count);
  }
  {
    const rows = await prisma.companyExpense.findMany({ where: { status: "approved" }, select: { date: true }, orderBy: { date: "desc" }, take: 1 });
    const count = await prisma.companyExpense.count({ where: { status: "approved" } });
    await latest("CompanyExpense", rows[0]?.date ?? null, count);
  }
  {
    const rows = await prisma.currencyConversion.findMany({ where: { status: "approved", deletedAt: null }, select: { date: true }, orderBy: { date: "desc" }, take: 1 });
    const count = await prisma.currencyConversion.count({ where: { status: "approved", deletedAt: null } });
    await latest("CurrencyConversion", rows[0]?.date ?? null, count);
  }
  {
    const rows = await prisma.declarerPayment.findMany({ where: { status: "approved" }, select: { date: true }, orderBy: { date: "desc" }, take: 1 });
    const count = await prisma.declarerPayment.count({ where: { status: "approved" } });
    await latest("DeclarerPayment", rows[0]?.date ?? null, count);
  }
  {
    const rows = await prisma.customerPayment.findMany({ where: { status: "approved" }, select: { date: true }, orderBy: { date: "desc" }, take: 1 });
    const count = await prisma.customerPayment.count({ where: { status: "approved" } });
    await latest("CustomerPayment", rows[0]?.date ?? null, count);
  }

  // ---- 2. Sept 16 / Sept 17 breakdown per source: approved vs every other status ----
  for (const [label, window] of [["2026-09-16", SEPT_16], ["2026-09-17", SEPT_17]] as const) {
    console.log(`\n--- 2. ${label} — every Cash Flow source, all statuses ---\n`);

    {
      const rows = await prisma.dailyReport.groupBy({ by: ["status"], where: { date: window, deletedAt: null }, _count: true, _sum: { cashCdf: true, cashUsd: true } });
      for (const r of rows) console.log(`DailyReport        status=${r.status.padEnd(10)} count=${r._count}  cashCdf=${r._sum.cashCdf ?? 0}  cashUsd=${r._sum.cashUsd ?? 0}`);
      if (rows.length === 0) console.log("DailyReport        (no rows this date)");
    }
    {
      const rows = await prisma.supplierPayment.groupBy({ by: ["status"], where: { date: window }, _count: true, _sum: { amountCdf: true, amountUsd: true } });
      for (const r of rows) console.log(`SupplierPayment    status=${r.status.padEnd(10)} count=${r._count}  amountCdf=${r._sum.amountCdf ?? 0}  amountUsd=${r._sum.amountUsd ?? 0}`);
      if (rows.length === 0) console.log("SupplierPayment    (no rows this date)");
    }
    {
      const rows = await prisma.branchPayment.groupBy({ by: ["status"], where: { date: window }, _count: true, _sum: { amountCdf: true, amountUsd: true } });
      for (const r of rows) console.log(`BranchPayment      status=${r.status.padEnd(10)} count=${r._count}  amountCdf=${r._sum.amountCdf ?? 0}  amountUsd=${r._sum.amountUsd ?? 0}`);
      if (rows.length === 0) console.log("BranchPayment      (no rows this date)");
    }
    {
      const rows = await prisma.companyExpense.groupBy({ by: ["status", "currency"], where: { date: window }, _count: true, _sum: { amount: true } });
      for (const r of rows) console.log(`CompanyExpense     status=${r.status.padEnd(10)} currency=${r.currency}  count=${r._count}  amount=${r._sum.amount ?? 0}`);
      if (rows.length === 0) console.log("CompanyExpense     (no rows this date)");
    }
    {
      const rows = await prisma.currencyConversion.groupBy({ by: ["status"], where: { date: window, deletedAt: null }, _count: true, _sum: { amount: true, convertedAmount: true } });
      for (const r of rows) console.log(`CurrencyConversion status=${r.status.padEnd(10)} count=${r._count}  amount=${r._sum.amount ?? 0}  convertedAmount=${r._sum.convertedAmount ?? 0}`);
      if (rows.length === 0) console.log("CurrencyConversion (no rows this date)");
    }
    {
      const rows = await prisma.declarerPayment.groupBy({ by: ["status"], where: { date: window }, _count: true, _sum: { amountCdf: true, amountUsd: true } });
      for (const r of rows) console.log(`DeclarerPayment    status=${r.status.padEnd(10)} count=${r._count}  amountCdf=${r._sum.amountCdf ?? 0}  amountUsd=${r._sum.amountUsd ?? 0}`);
      if (rows.length === 0) console.log("DeclarerPayment    (no rows this date)");
    }
    {
      const rows = await prisma.customerPayment.groupBy({ by: ["status"], where: { date: window }, _count: true, _sum: { amountCdf: true, amountUsd: true } });
      for (const r of rows) console.log(`CustomerPayment    status=${r.status.padEnd(10)} count=${r._count}  amountCdf=${r._sum.amountCdf ?? 0}  amountUsd=${r._sum.amountUsd ?? 0}`);
      if (rows.length === 0) console.log("CustomerPayment    (no rows this date)");
    }
  }

  console.log(`\n${"=".repeat(78)}`);
  console.log("If any row above shows status=approved with count > 0 for 2026-09-16 or");
  console.log("2026-09-17, that source's data DOES exist and SHOULD appear in Cash Flow —");
  console.log("continue investigating getCashLedger/the report's actual from/to at request");
  console.log("time. If every 2026-09-16/17 row is pending/submitted/draft/rejected/");
  console.log("cancelled (never approved), Cash Flow correctly excludes them — no bug.");
  console.log("=".repeat(78));
}

main().finally(() => prisma.$disconnect());
