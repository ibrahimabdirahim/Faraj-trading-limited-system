// GLOBAL DECLARER RECONCILIATION (2026-12-04) — moves EVERY existing declarer purchase onto the definitive workflow: PURCHASE = declaration charge, DISPATCH = inventory only.
//
// Two stored facts are changed per declarer, together, in ONE transaction, and nothing else:
//   · every pre-rule purchase (declarationOnPurchase = false, not voided) is flagged true — its lines' saved Declarer Totals become the purchase charge (quantity × declaration value, the purchase's
//     currency at its own saved rate, dated the purchase date, honouring the declarer's opening-balance effective date exactly as every other charge does);
//   · every approved dispatch's established charge (stored snapshot, or derived for pre-snapshot dispatches) is set to an explicit EMPTY snapshot ([]): the dispatch keeps every inventory effect, its
//     lines, costs, dates, references and approval; it simply charges nothing.
// No amount, date, rate, reference, payment, opening balance, purchase line or audit row is changed or deleted. The previous snapshots are returned (and written to the audit entry) so the exact
// earlier state can be restored. Doing only half of this would charge the goods twice or never; the apply step therefore refuses to commit a declarer whose resulting balance differs from the
// balance the plan EXPECTED (computed beforehand with the very same fold the canonical reader uses), and refuses a plan that changed since it was reviewed.
//
// REPORT = read-only (no writes). APPLY is gated by the plan hash of the reviewed report (scripts/declarerGlobalReconcile.ts requires it).
import { createHash } from "node:crypto";
import { prisma } from "./db";
import { getDeclarerCharges, getDeclarerBalanceOnly, getDispatchChargeSources, foldDeclarerBalance, relevantCharges, relevantSince, type DeclarerCharge } from "./declarers";
import { openingAmountsAsOf } from "./openingEligibility";
import { businessDayEndNow } from "./timezone";
import { declarerDispatchNumber, fmtDateInput } from "./format";

const EPS = 1e-6;
export type Money = { cdf: number; usd: number };

export type PurchasePlanRow = {
  purchaseId: string; reference: string; date: string; currency: string; exchangeRate: number | null;
  declarationValue: number;          // Σ quantity × declaration value of its lines, in the purchase currency
  chargedByDispatches: number;       // what approved dispatches have already charged against THIS purchase (same currency)
  proposedDebit: number;             // the purchase debit the new rule creates (0 when the opening balance already carries it)
  note: string;
};
export type DispatchPlanRow = { dispatchId: string; reference: string; date: string; reversal: Record<string, number>; drawsFrom: string[]; previousAllocation: unknown; note: string };
export type DeclarerPlan = {
  declarerId: string; declarer: string;
  current: Money; expected: Money;   // closing balances, CDF / USD, before and after (signed, the existing convention: negative = owes Faraj... as stored)
  purchases: PurchasePlanRow[]; dispatches: DispatchPlanRow[];
  alreadyNewRule: number;            // purchases already charged at purchase
  warnings: string[]; blockers: string[];
  rollback: { dispatches: { id: string; declarationAllocation: unknown }[]; purchaseIds: string[] };
};
export type GlobalPlan = { generatedAt: string; declarers: DeclarerPlan[]; planHash: string };

const refOf = (invoice: string, id: string) => invoice || `PR-${id.slice(-8).toUpperCase()}`;
const close = (a: number, b: number) => Math.abs(a - b) < EPS;

export async function planGlobalReconciliation(opts: { declarerIds?: string[] } = {}): Promise<GlobalPlan> {
  const declarers = await prisma.declarer.findMany({
    where: opts.declarerIds ? { id: { in: opts.declarerIds } } : {}, orderBy: { name: "asc" },
    select: {
      id: true, name: true, openingBalance: true,
      payments: { where: { status: "approved" }, select: { date: true, amountCdf: true, amountUsd: true, usdSettlesCdf: true, cdfSettlesUsd: true, exchangeRate: true } },
      purchases: { where: { voidedAt: null }, orderBy: { date: "asc" }, select: { id: true, invoiceNumber: true, date: true, currency: true, exchangeRate: true, declarationOnPurchase: true, lines: { select: { id: true, productId: true, productName: true, quantity: true, declarationFee: true } } } },
      dispatches: { where: { status: "approved" }, orderBy: { date: "asc" }, select: { id: true, seq: true, date: true, declarationAllocation: true } },
    },
  });
  const ids = declarers.map((d) => d.id);
  const [chargesBy, sources] = await Promise.all([getDeclarerCharges(ids), getDispatchChargeSources(ids)]);
  const asOf = await businessDayEndNow();
  const plans: DeclarerPlan[] = [];

  for (const d of declarers) {
    const all = chargesBy.get(d.id) ?? [];
    const dispatchCharges = all.filter((c) => c.dispatchId !== "");
    const payments = relevantSince(d.payments, d.openingBalance);
    const opening = openingAmountsAsOf(d.openingBalance, asOf);
    const fold = (charges: DeclarerCharge[]) => foldDeclarerBalance(relevantCharges(charges, d.openingBalance), payments, opening);
    const warnings: string[] = [], blockers: string[] = [];

    // Self-check: the simulator reproduces the canonical balance for the CURRENT state, or nothing it predicts can be trusted.
    const canonical = (await getDeclarerBalanceOnly(d.id))!;
    const now = fold(all);
    if (!close(now.balanceCdf, canonical.balanceCdf) || !close(now.balanceUsd, canonical.balanceUsd)) blockers.push(`simulator mismatch: simulated ${now.balanceCdf}/${now.balanceUsd} ≠ canonical ${canonical.balanceCdf}/${canonical.balanceUsd}`);

    const legacy = d.purchases.filter((p) => !p.declarationOnPurchase);
    const flagged = d.purchases.filter((p) => p.declarationOnPurchase);
    const drawnBy = (purchaseId: string) => sources.filter((s) => s.sourceId === purchaseId);

    // Detect duplicates / orphans BEFORE anything is proposed.
    for (const p of flagged) if (drawnBy(p.id).length > 0) blockers.push(`DUPLICATE: purchase ${refOf(p.invoiceNumber, p.id)} is charged at purchase AND by a dispatch`);
    const known = new Set(d.purchases.map((p) => p.id));
    for (const s of sources) {
      if (!d.dispatches.some((x) => x.id === s.dispatchId)) continue; // another declarer's dispatch
      if (!known.has(s.sourceId)) warnings.push(`dispatch ${s.dispatchId.slice(-6)} charges a purchase that is voided / not this declarer's (${s.sourceId.slice(-6)}) — its charge is reversed with the dispatch, nothing replaces it`);
    }

    // The new purchase charges (exactly what loadChargeFacts derives for a flagged purchase).
    const added: DeclarerCharge[] = legacy.flatMap((p) => p.lines.filter((l) => l.quantity > 0 && l.declarationFee > 0).map((l) => ({
      purchaseId: p.id, productName: l.productName, declarerId: d.id, productId: l.productId ?? "", dispatchId: "", lineId: l.id, date: p.date, layerDate: p.date,
      quantity: l.quantity, declarationFee: l.declarationFee, amount: l.quantity * l.declarationFee, currency: p.currency, exchangeRate: p.exchangeRate,
    })));
    const expectedFold = fold([...all.filter((c) => c.dispatchId === ""), ...added]); // every dispatch charge dropped, every legacy purchase charged
    const expected: Money = { cdf: expectedFold.balanceCdf, usd: expectedFold.balanceUsd };

    const purchases: PurchasePlanRow[] = legacy.map((p) => {
      const value = p.lines.reduce((a, l) => a + l.quantity * l.declarationFee, 0);
      const charged = drawnBy(p.id).reduce((a, s) => a + s.amount, 0);
      const counted = relevantCharges(added.filter((c) => c.purchaseId === p.id), d.openingBalance).reduce((a, c) => a + c.amount, 0);
      const notes: string[] = [];
      if (value <= 0) notes.push("no declaration value — nothing to charge");
      if (value > 0 && counted === 0) notes.push("dated before the opening balance's effective date — already carried by the opening balance");
      if (charged > value + EPS) notes.push(`dispatches charged ${charged} > declaration value ${value} (the purchase value was edited or layers differ) — review`);
      if (charged > value + EPS) warnings.push(`purchase ${refOf(p.invoiceNumber, p.id)}: dispatch charges exceed its declaration value`);
      if (value > 0 && p.currency === "USD" && !p.exchangeRate) notes.push("USD purchase with no saved rate — shows no CDF equivalent (never invented)");
      if (value > 0 && p.currency === "CDF" && !p.exchangeRate) notes.push("CDF purchase with no saved rate — shows no USD equivalent (never invented)");
      return { purchaseId: p.id, reference: refOf(p.invoiceNumber, p.id), date: fmtDateInput(p.date), currency: p.currency, exchangeRate: p.exchangeRate, declarationValue: value, chargedByDispatches: charged, proposedDebit: counted, note: notes.join("; ") };
    });

    const countedDispatch = relevantCharges(dispatchCharges, d.openingBalance);
    const dispatchRows: DispatchPlanRow[] = d.dispatches.filter((x) => dispatchCharges.some((c) => c.dispatchId === x.id)).map((x) => {
      const mine = countedDispatch.filter((c) => c.dispatchId === x.id);
      const reversal: Record<string, number> = {};
      for (const c of mine) reversal[c.currency] = (reversal[c.currency] ?? 0) + c.amount;
      const draws = [...new Set(sources.filter((s) => s.dispatchId === x.id).map((s) => s.sourceId))];
      return {
        dispatchId: x.id, reference: declarerDispatchNumber(x.seq), date: fmtDateInput(x.date), reversal, previousAllocation: x.declarationAllocation,
        drawsFrom: draws.map((id) => { const p = d.purchases.find((q) => q.id === id); return p ? refOf(p.invoiceNumber, p.id) : id.slice(-6); }),
        note: draws.length > 1 ? "FIFO split across several purchases" : "",
      };
    });
    // Every approved dispatch is stamped [] (including ones that charged nothing), so none can ever derive a charge again.
    const toStamp = d.dispatches.filter((x) => !(Array.isArray(x.declarationAllocation) && (x.declarationAllocation as unknown[]).length === 0));

    plans.push({
      declarerId: d.id, declarer: d.name, current: { cdf: canonical.balanceCdf, usd: canonical.balanceUsd }, expected, purchases, dispatches: dispatchRows, alreadyNewRule: flagged.length,
      warnings, blockers, rollback: { dispatches: toStamp.map((x) => ({ id: x.id, declarationAllocation: x.declarationAllocation })), purchaseIds: legacy.map((p) => p.id) },
    });
  }

  const body = plans.map((p) => ({ id: p.declarerId, cur: p.current, exp: p.expected, pur: p.purchases.map((x) => [x.purchaseId, x.proposedDebit]), dis: p.rollback.dispatches.map((x) => [x.id, JSON.stringify(x.declarationAllocation)]) }));
  return { generatedAt: new Date().toISOString(), declarers: plans, planHash: createHash("sha256").update(JSON.stringify(body)).digest("hex").slice(0, 16) };
}

export type ApplyResult = { declarerId: string; declarer: string; status: "applied" | "skipped" | "failed"; reason?: string; before?: Money; after?: Money };

// Per declarer, one transaction. A declarer with a blocker is skipped; a result that differs from the expected balance rolls that declarer back.
export async function applyGlobalReconciliation(reviewedPlanHash: string, opts: { declarerIds?: string[] } = {}): Promise<ApplyResult[]> {
  const plan = await planGlobalReconciliation(opts);
  if (plan.planHash !== reviewedPlanHash) throw new Error(`The plan changed since it was reviewed (reviewed ${reviewedPlanHash}, now ${plan.planHash}). Re-run the report and review it again.`);
  const results: ApplyResult[] = [];
  for (const p of plan.declarers) {
    if (p.blockers.length > 0) { results.push({ declarerId: p.declarerId, declarer: p.declarer, status: "skipped", reason: p.blockers.join(" | ") }); continue; }
    try {
      const after = await prisma.$transaction(async (tx) => {
        for (const x of p.rollback.dispatches) await tx.declarerDispatch.update({ where: { id: x.id }, data: { declarationAllocation: [] } });
        await tx.supplierPurchase.updateMany({ where: { id: { in: p.rollback.purchaseIds }, declarerId: p.declarerId, voidedAt: null, declarationOnPurchase: false }, data: { declarationOnPurchase: true } });
        const bal = (await getDeclarerBalanceOnly(p.declarerId, tx))!;
        if (!close(bal.balanceCdf, p.expected.cdf) || !close(bal.balanceUsd, p.expected.usd)) throw new Error(`result ${bal.balanceCdf}/${bal.balanceUsd} ≠ expected ${p.expected.cdf}/${p.expected.usd} — rolled back`);
        await tx.auditLog.create({ data: {
          action: "reconcile", entity: "Declarer", role: "system",
          detail: `Declarer ${p.declarer} moved to purchase-based declaration charges — ${p.rollback.purchaseIds.length} purchase(s) flagged, ${p.rollback.dispatches.length} dispatch charge snapshot(s) emptied. Balance ${p.current.cdf} FC / ${p.current.usd} USD → ${bal.balanceCdf} FC / ${bal.balanceUsd} USD. Rollback: purchases ${p.rollback.purchaseIds.join(",")}; snapshots ${JSON.stringify(p.rollback.dispatches)}`.slice(0, 60_000),
        } });
        return { cdf: bal.balanceCdf, usd: bal.balanceUsd };
      }, { timeout: 60_000 });
      results.push({ declarerId: p.declarerId, declarer: p.declarer, status: "applied", before: p.current, after });
    } catch (e) {
      results.push({ declarerId: p.declarerId, declarer: p.declarer, status: "failed", reason: (e as Error).message });
    }
  }
  return results;
}
