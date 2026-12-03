// DECLARER CHARGE RECONCILIATION (2026-12-03) — the reviewed, explicit way to move a pre-rule record onto the definitive workflow (PURCHASE = declaration charge, DISPATCH = inventory only).
// Nothing here runs by itself; scripts/reconcileDeclarerCharges.ts calls it (dry-run by default). It changes ONLY two things, both reversible, and never an amount, date, rate, payment, opening balance or audit row:
//   · excludeDispatchIds — an approved dispatch's established charge is set to an explicit EMPTY snapshot (declarationAllocation = []): the dispatch keeps every inventory effect, but charges nothing;
//   · chargePurchaseIds  — a pre-rule purchase is flagged declarationOnPurchase = true: its lines' saved Declarer Totals become the purchase charge.
// Guard: a purchase is refused if any dispatch (that stays charged) still charges units of it — the same goods would be charged twice.
import { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { getDeclarerBalanceOnly, getDispatchChargeSources } from "./declarers";

export type ReconcilePlan = { declarerId: string; excludeDispatchIds: string[]; chargePurchaseIds: string[] };
export type ReconcileResult = {
  ok: boolean; errors: string[]; applied: boolean;
  before: { balanceCdf: number; balanceUsd: number }; after: { balanceCdf: number; balanceUsd: number } | null;
  rollback: { dispatches: { id: string; declarationAllocation: unknown }[]; purchaseIds: string[] };
};

export async function reconcileDeclarerCharges(plan: ReconcilePlan, opts: { apply: boolean }): Promise<ReconcileResult> {
  const errors: string[] = [];
  const before = (await getDeclarerBalanceOnly(plan.declarerId))!;
  const dispatches = await prisma.declarerDispatch.findMany({ where: { id: { in: plan.excludeDispatchIds }, declarerId: plan.declarerId, status: "approved" }, select: { id: true, declarationAllocation: true } });
  for (const id of plan.excludeDispatchIds) if (!dispatches.some((d) => d.id === id)) errors.push(`Dispatch ${id} is not an approved dispatch of this declarer.`);
  const purchases = await prisma.supplierPurchase.findMany({ where: { id: { in: plan.chargePurchaseIds }, declarerId: plan.declarerId, voidedAt: null, declarationOnPurchase: false }, select: { id: true } });
  for (const id of plan.chargePurchaseIds) if (!purchases.some((p) => p.id === id)) errors.push(`Purchase ${id} is not an active, pre-rule purchase of this declarer.`);
  const stillCharging = (await getDispatchChargeSources([plan.declarerId])).filter((c) => plan.chargePurchaseIds.includes(c.sourceId) && !plan.excludeDispatchIds.includes(c.dispatchId));
  for (const c of stillCharging) errors.push(`Purchase ${c.sourceId} is already charged by dispatch ${c.dispatchId} (${c.amount}) — charging it at purchase too would charge the same goods twice. Exclude that dispatch's charge in the same plan, or leave this purchase.`);
  const rollback = { dispatches: dispatches.map((d) => ({ id: d.id, declarationAllocation: d.declarationAllocation })), purchaseIds: purchases.map((p) => p.id) };
  if (errors.length > 0 || !opts.apply) return { ok: errors.length === 0, errors, applied: false, before, after: null, rollback };
  await prisma.$transaction(async (tx) => {
    for (const d of dispatches) await tx.declarerDispatch.update({ where: { id: d.id }, data: { declarationAllocation: [] as Prisma.InputJsonValue } });
    await tx.supplierPurchase.updateMany({ where: { id: { in: purchases.map((p) => p.id) } }, data: { declarationOnPurchase: true } });
  });
  return { ok: true, errors, applied: true, before, after: (await getDeclarerBalanceOnly(plan.declarerId))!, rollback };
}
