// READ ONLY. Transport and driver payments saved WITHOUT an exchange rate, and what the Finance rate history can show about each. It changes nothing and back-fills nothing.
// Every query runs inside a READ ONLY transaction, so Postgres itself refuses any write. Works before and after the 2026-12-08 migration.
// Run:  npx tsx scripts/auditTransportPaymentRatesReadonly.ts
//
// No rate was ever recorded for these payments, so nothing here is a fact about them. The existing business rule for the other payment forms is "the Finance rate current when the payment is recorded":
//   CANDIDATE — recorded on its own payment date, a Finance rate was in effect then, and Finance did not change the rate that day.
//   REVIEW    — back-dated, or the rate changed that day: more than one rate is arguable.
//   NONE      — no Finance rate existed when it was recorded.
// Any back-fill is a separate, reversible change that the owner approves first.
// For each payment it also says which account(s) the payment reached today and, for a CANDIDATE, the PROPOSED rate and the other-currency equivalent it would add to the branch account. These are proposals only.
//   --csv=<file>  also writes the proposal (every payment id and the rate it would receive; reverting = setting those ids' rate back to empty).
import { prisma } from "../lib/db";
import { fmtDateInput } from "../lib/format";
import { getConfiguredTimezone } from "../lib/timezone";
import { rateEvidence, otherCurrencyEquivalent } from "../lib/transportRateEvidence";
import { transportNumber, transportPaymentNumber, driverPaymentNumber } from "../lib/transport";

const select = { id: true, seq: true, amount: true, currency: true, date: true, createdAt: true, status: true, affectsBranchBalance: true, branch: { select: { name: true } } } as const;

async function main() {
  const tz = await getConfiguredTimezone();
  await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    const columns = await tx.$queryRaw<{ t: string }[]>`SELECT table_name AS t FROM information_schema.columns WHERE table_name IN ('TransportPayment','DriverPayment') AND column_name = 'exchangeRate'`;
    const rated = new Set<string>();
    if (columns.some((c) => c.t === "TransportPayment")) for (const r of await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "TransportPayment" WHERE "exchangeRate" IS NOT NULL`) rated.add(r.id);
    if (columns.some((c) => c.t === "DriverPayment")) for (const r of await tx.$queryRaw<{ id: string }[]>`SELECT "id" FROM "DriverPayment" WHERE "exchangeRate" IS NOT NULL`) rated.add(r.id);
    const transport = await tx.transportPayment.findMany({ select: { ...select, transport: { select: { seq: true } } }, orderBy: { date: "asc" } });
    const driver = await tx.driverPayment.findMany({ select, orderBy: { date: "asc" } });
    const rates = await tx.exchangeRate.findMany({ orderBy: { effectiveAt: "asc" }, select: { rate: true, effectiveAt: true, createdAt: true } });

    const rows = [
      ...transport.map((p) => ({ ...p, ref: `${transportPaymentNumber(p.seq)} (${transportNumber(p.transport.seq)})` })),
      ...driver.map((p) => ({ ...p, ref: driverPaymentNumber(p.seq) })),
    ].filter((p) => !rated.has(p.id)).map((p) => {
      const day = fmtDateInput(p.date);
      const { finding, inEffect, why, rate: proposedRate } = rateEvidence(p, rates, tz);
      const other = p.currency === "USD" ? "CDF" : "USD";
      const equivalent = proposedRate === null ? null : otherCurrencyEquivalent(p.amount, p.currency, proposedRate).amount;
      const reached = p.status !== "approved" ? "not yet (pending)" : p.affectsBranchBalance ? `branch ${p.currency} only` : `company cash ${p.currency} only`;
      return { id: p.id, payment: p.ref, date: day, branch: p.affectsBranchBalance ? p.branch?.name ?? "—" : "—", amount: p.amount, currency: p.currency, status: p.status, paidFrom: p.affectsBranchBalance ? "branch" : "company", reachedToday: reached, finding, financeRateWhenRecorded: inEffect?.rate ?? "—", why, proposedRate, [`proposed ${other} equivalent`]: equivalent, branchAccountEffect: finding === "CANDIDATE" && p.affectsBranchBalance && p.status === "approved" ? `${other} account would also fall by ${equivalent}` : "—" };
    });
    const show = rows.map((r) => { const { id, ...rest } = r; void id; return rest; });

    console.log(`Transport / driver payments: ${transport.length + driver.length}. With a saved rate: ${rated.size}. Without: ${rows.length}.`);
    if (!rows.length) return;
    console.table(show);
    for (const f of ["CANDIDATE", "REVIEW", "NONE"]) console.log(`${f}: ${rows.filter((r) => r.finding === f).length}`);
    const csvArg = process.argv.find((a) => a.startsWith("--csv="));
    if (csvArg) {
      const { writeFileSync } = await import("node:fs");
      const head = ["id", "payment", "date", "branch", "amount", "currency", "status", "paidFrom", "finding", "proposedRate"];
      writeFileSync(csvArg.slice(6), [head.join(","), ...rows.map((r) => head.map((h) => JSON.stringify((r as Record<string, unknown>)[h] ?? "")).join(","))].join("\n") + "\n");
      console.log(`Proposal written to ${csvArg.slice(6)} (a local file; nothing was changed in the database).`);
    }
    console.log("Nothing was changed. These payments keep no rate until a back-fill is separately approved.");
  }, { timeout: 60_000 });
}
main().finally(() => prisma.$disconnect());
