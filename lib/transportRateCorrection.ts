// Approved correction of transport / driver payments that were saved without an exchange rate (see lib/transportRateEvidence.ts).
// A payment that reaches a branch account in one currency only gains its other-currency effect once it carries a rate; this stores that rate.
//
// Never automatic. The caller passes the payment ids and the rate the owner approved. Every row is planned (read-only) first; applying needs the plan's
// confirmation code, so only exactly what was reviewed can be written. Per payment, in ONE transaction:
//   - the payment's rate is set only where it is still empty (a payment that already has a rate is never touched),
//   - the linked branch-funded charge expense gets the same rate, only where it has none,
//   - one audit-log entry records the previous and new values and the reason.
// Nothing else changes: amount, date, branch, status, charges and company cash are untouched. Reverting sets the rate back to empty on exactly those rows.
import { createHash } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { fmtDateInput } from "./format";
import { rateEvidence, otherCurrencyEquivalent, type RateEvidence } from "./transportRateEvidence";
import { transportPaymentNumber, driverPaymentNumber, transportNumber } from "./transport";

export type CorrectionInput = { id: string; rate: number; note?: string };
export type CorrectionPlan = {
  id: string; kind: "transport" | "driver"; ref: string; branch: string | null; branchFunded: boolean; status: string;
  amount: number; currency: string; date: string; currentRate: number | null; rate: number; note: string;
  evidence: RateEvidence; equivalent: { currency: "USD" | "CDF"; amount: number };
  chargeExpense: { id: string; amount: number; currency: string; currentRate: number | null } | null;
  problem: string | null;
};

type Db = PrismaClient | Prisma.TransactionClient;

export async function planCorrections(db: Db, inputs: CorrectionInput[], tz: string, revert = false): Promise<CorrectionPlan[]> {
  const rates = await db.exchangeRate.findMany({ orderBy: { effectiveAt: "asc" }, select: { rate: true, effectiveAt: true, createdAt: true } });
  const plans: CorrectionPlan[] = [];
  const seen = new Set<string>();
  for (const input of inputs) {
    const tp = await db.transportPayment.findUnique({ where: { id: input.id }, include: { branch: { select: { name: true } }, transport: { select: { seq: true } } } });
    const dp = tp ? null : await db.driverPayment.findUnique({ where: { id: input.id }, include: { branch: { select: { name: true } } } });
    const p = tp ?? dp;
    if (!p) { plans.push({ id: input.id, kind: "transport", ref: "?", branch: null, branchFunded: false, status: "?", amount: 0, currency: "?", date: "?", currentRate: null, rate: input.rate, note: input.note ?? "", evidence: { finding: "NONE", rate: null, inEffect: null, why: "", paymentDay: "", recordedDay: "" }, equivalent: { currency: "USD", amount: 0 }, chargeExpense: null, problem: "no such payment" }); continue; }
    const kind = tp ? "transport" : "driver";
    const evidence = rateEvidence(p, rates, tz);
    const expense = await db.companyExpense.findUnique({ where: { sourceType_sourceId: { sourceType: tp ? "transportPayment" : "driverPayment", sourceId: p.id } }, select: { id: true, amount: true, currency: true, exchangeRate: true, paidByBranchId: true } });
    const note = (input.note ?? "").trim();
    let problem: string | null = null;
    if (seen.has(p.id)) problem = "listed twice";
    else if (!Number.isFinite(input.rate) || input.rate <= 0) problem = "the rate must be greater than zero";
    else if (revert) { if (p.exchangeRate !== input.rate) problem = `its saved rate is ${p.exchangeRate ?? "empty"}, not ${input.rate}: not reverting`; }
    else if (p.exchangeRate !== null) problem = `it already has a saved rate (${p.exchangeRate}): never overwritten`;
    else if (!(evidence.finding === "CANDIDATE" && evidence.rate === input.rate) && !note) problem = `${evidence.finding === "CANDIDATE" ? `the Finance history shows ${evidence.rate}` : `the Finance history gives no single rate (${evidence.why})`}; a different rate needs the owner's written basis (note)`;
    seen.add(p.id);
    plans.push({
      id: p.id, kind, ref: tp ? `${transportPaymentNumber(tp.seq)} (${transportNumber(tp.transport.seq)})` : driverPaymentNumber(p.seq),
      branch: p.branch?.name ?? null, branchFunded: p.affectsBranchBalance, status: p.status, amount: p.amount, currency: p.currency, date: fmtDateInput(p.date),
      currentRate: p.exchangeRate, rate: input.rate, note, evidence,
      equivalent: otherCurrencyEquivalent(p.amount, p.currency, input.rate),
      chargeExpense: expense && expense.paidByBranchId ? { id: expense.id, amount: expense.amount, currency: expense.currency, currentRate: expense.exchangeRate } : null,
      problem,
    });
  }
  return plans;
}

// What must be re-confirmed before anything is written: which rows, which rate, which direction.
export function confirmationCode(plans: CorrectionPlan[], revert: boolean): string {
  return createHash("sha256").update(`${revert ? "revert" : "apply"}\n${plans.map((p) => `${p.id}|${p.rate}`).sort().join("\n")}`).digest("hex").slice(0, 12);
}

export async function applyCorrections(prisma: PrismaClient, plans: CorrectionPlan[], opts: { revert: boolean; confirm: string; reason: string }): Promise<{ payments: number; expenses: number }> {
  if (plans.some((p) => p.problem)) throw new Error("Not applying: " + plans.filter((p) => p.problem).map((p) => `${p.ref}: ${p.problem}`).join("; "));
  if (plans.length === 0) throw new Error("Not applying: nothing to correct.");
  if (opts.confirm !== confirmationCode(plans, opts.revert)) throw new Error("Not applying: the confirmation code does not match these payments and rates.");
  let payments = 0, expenses = 0;
  await prisma.$transaction(async (tx) => {
    for (const p of plans) {
      const from = opts.revert ? p.rate : null, to = opts.revert ? null : p.rate;
      const done = p.kind === "transport"
        ? await tx.transportPayment.updateMany({ where: { id: p.id, exchangeRate: from }, data: { exchangeRate: to } })
        : await tx.driverPayment.updateMany({ where: { id: p.id, exchangeRate: from }, data: { exchangeRate: to } });
      if (done.count !== 1) throw new Error(`${p.ref} changed while applying; nothing was written.`);
      payments++;
      let expenseId: string | null = null;
      if (p.chargeExpense && p.chargeExpense.currentRate === (opts.revert ? p.rate : null)) {
        const e = await tx.companyExpense.updateMany({ where: { id: p.chargeExpense.id, exchangeRate: from }, data: { exchangeRate: to } });
        if (e.count === 1) { expenses++; expenseId = p.chargeExpense.id; }
      }
      await tx.auditLog.create({
        data: {
          action: opts.revert ? "correction-reverted" : "correction", entity: p.kind === "transport" ? "TransportPayment" : "DriverPayment", role: "approved correction", branchName: p.branch,
          detail: `${p.ref}: exchange rate ${opts.revert ? `${p.rate} → none` : `none → ${p.rate} FC/$`} (${p.equivalent.currency} equivalent ${p.equivalent.amount}); ${opts.reason}${expenseId ? "; its charge expense carries the same rate" : ""}`,
          previousValues: JSON.stringify({ exchangeRate: from }), newValues: JSON.stringify({ exchangeRate: to }),
        },
      });
    }
  }, { timeout: 60_000 });
  return { payments, expenses };
}
