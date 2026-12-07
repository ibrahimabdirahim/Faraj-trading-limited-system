// READ ONLY. Lists approved records whose charge expense is still booked against company cash although the 2026-12-07 rule puts it on the paying / sending branch:
// Supplier and Declarer payments made with a branch's money, Cash Collections, and Branch to Branch Payments (the sending branch). All were approved before that date.
// Every query runs inside a READ ONLY transaction, so Postgres itself refuses any write. Run:  npx tsx scripts/auditBranchPaidChargesReadonly.ts
//
// Correcting a listed row is the OWNER's decision, one payment at a time, through the application (never SQL): Unapprove the payment, then Approve it again with nothing edited.
// Approval rewrites the same charge expense row onto the branch: Available Cash goes up by the charge and the branch's outstanding falls by it. The payee's balance and the principal do not change.
import { prisma } from "../lib/db";
import { fmtDateInput } from "../lib/format";

async function main() {
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    const where = { status: "approved", affectsBranchBalance: true, branchId: { not: null }, charges: { gt: 0 } };
    const supplier = await tx.supplierPayment.findMany({ where: { ...where, kind: "payment" }, include: { supplier: { select: { name: true } }, branch: { select: { name: true } } }, orderBy: { date: "asc" } });
    const declarer = await tx.declarerPayment.findMany({ where, include: { declarer: { select: { name: true } }, branch: { select: { name: true } } }, orderBy: { date: "asc" } });
    const collections = await tx.branchPayment.findMany({ where: { status: "approved", charges: { gt: 0 }, flowDirection: { not: "us_to_branch" } }, include: { branch: { select: { name: true } } }, orderBy: { date: "asc" } });
    const transfers = await tx.branchToBranchPayment.findMany({ where: { status: "approved", charges: { gt: 0 } }, include: { fromBranch: { select: { name: true } }, toBranch: { select: { name: true } } }, orderBy: { date: "asc" } });
    const payments = [
      ...collections.map((p) => ({ type: "branchPayment", id: p.id, ref: `cash collection #${p.seq}`, payee: "company", branch: p.branch.name, date: p.date })),
      ...transfers.map((p) => ({ type: "branchToBranchPayment", id: p.id, ref: `branch transfer #${p.seq}`, payee: p.toBranch.name, branch: p.fromBranch.name, date: p.date })),
      ...supplier.map((p) => ({ type: "supplierPayment", id: p.id, ref: `supplier payment #${p.seq}`, payee: p.supplier.name, branch: p.branch?.name ?? "—", date: p.date })),
      ...declarer.map((p) => ({ type: "declarerPayment", id: p.id, ref: `declarer payment #${p.seq}`, payee: p.declarer.name, branch: p.branch?.name ?? "—", date: p.date })),
    ];
    const charges = await tx.companyExpense.findMany({ where: { status: "approved", paidByBranchId: null, sourceType: { in: ["supplierPayment", "declarerPayment", "branchPayment", "branchToBranchPayment"] }, sourceId: { in: payments.map((p) => p.id) } } });
    const byKey = new Map(charges.map((c) => [`${c.sourceType}:${c.sourceId}`, c]));
    const affected = payments.flatMap((p) => { const c = byKey.get(`${p.type}:${p.id}`); return c ? [{ payment: p.ref, date: fmtDateInput(p.date), payee: p.payee, branch: p.branch, currency: c.currency, charge: c.amount }] : []; });
    if (!affected.length) { console.log("No affected payments: every approved charge that belongs to a branch is already booked to it."); return; }
    console.table(affected);
    for (const cur of ["CDF", "USD"]) console.log(`Total ${cur} charged to company cash instead of a branch: ${affected.filter((a) => a.currency === cur).reduce((s, a) => s + a.charge, 0)}`);
  }, { timeout: 60_000 });
}
main().finally(() => prisma.$disconnect());
