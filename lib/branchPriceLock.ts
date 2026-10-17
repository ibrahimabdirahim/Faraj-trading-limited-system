// Branch Manager price lock (2026-10-17 "Branch Managers cannot edit product prices").
//
// On the branch side ("Receive Goods" = the Branch Goods Dispatch record, and the Branch Goods
// Settlement that returns goods to Central) a Branch Manager enters QUANTITIES; the unit price /
// unit value of the goods is Head Office's figure, never the manager's. The forms show it read-only,
// and — because a form is not a guard — the server actions run these helpers for a Branch Manager
// caller so a hand-crafted request cannot carry its own prices either. Admin-side users (any other
// role with the module permission) are untouched: they keep editing prices before approval exactly
// as before, and approval locks the record as before. Pure and DOM/Prisma-free so every rule is
// unit-tested (tests/goodsReceivedEditingAndPurchaseAutofill.test.ts).
import { defaultCentralPriceIn } from "./productDefaultPrice";

// The Role.key the whole /branch-manager surface is keyed on (lib/branchManagerAccess.ts re-exports it).
export const BRANCH_MANAGER_ROLE_KEY = "branch_manager";
export function isBranchManagerRole(roleKey: string | null | undefined): boolean {
  return roleKey === BRANCH_MANAGER_ROLE_KEY;
}

// EDITABLE UNTIL APPROVED (2026-10-17 "Goods Received editable before approval"): the statuses an
// existing Goods Dispatch may still be corrected in — everything before approval. Approved is locked
// (it has moved Central Stock and the branch's balance; only unapprove reopens it), cancelled is
// terminal. Shared by updateBranchGoodsDispatch (server) and the row actions (UI) so they can't drift.
// Kept here, not in app/actions.ts: a "use server" module may export only async functions.
export const BRANCH_DISPATCH_EDITABLE_STATUSES = ["draft", "submitted", "rejected"] as const;
export function isBranchDispatchEditable(status: string): boolean {
  return (BRANCH_DISPATCH_EDITABLE_STATUSES as readonly string[]).includes(status);
}

export type DispatchLineIn = { productId?: string | null; productName: string; quantity: number; unitPrice?: number };
export type DispatchLinePriced = { productId?: string | null; productName: string; quantity: number; unitPrice: number };
export type CentralPriceMap = Map<string, { unitCost: number; currency: string }>;

// Head Office's price for every line of a Branch Manager's dispatch:
//   1. a line already saved on THIS record for the same product keeps its stored price (set by
//      Head Office, or the Central price at the time it was first saved) — editing the quantity of
//      an existing line never reprices it. Several lines for one product are matched in order (the
//      k-th new line of a product takes the k-th stored line's price), so no line can borrow another
//      line's price; a line beyond the stored count is a NEW line;
//   2. a new line takes the CURRENT Central Stock price (the same default the Admin form shows —
//      owner rule 2026-10-08), expressed in the dispatch's currency at the COMPANY's current rate
//      (never a client-supplied rate — the caller passes the authoritative rate, or null);
//   3. no Central price, no company rate to convert one, or a free-text line with no catalogue
//      product → an explicit error. Never the client's number, never 0, never a guess.
export function resolveHeadOfficeDispatchPrices(
  lines: DispatchLineIn[],
  existingLines: { productId: string | null; unitPrice: number }[],
  central: CentralPriceMap,
  currency: "CDF" | "USD",
  companyRate: number | null | undefined,
): { ok: true; lines: DispatchLinePriced[] } | { ok: false; error: string } {
  const stored = new Map<string, number[]>();
  for (const l of existingLines) if (l.productId && l.unitPrice > 0) (stored.get(l.productId) ?? stored.set(l.productId, []).get(l.productId)!).push(l.unitPrice);
  const out: DispatchLinePriced[] = [];
  for (const l of lines) {
    const name = l.productName?.trim() ?? "";
    if (!name) continue; // a blank trailing row — the validator drops these too
    if (!l.productId) return { ok: false, error: `Select a registered product for "${name}" — prices are set by Head Office, so free-text lines can't be received.` };
    const queue = stored.get(l.productId);
    const kept = queue && queue.length ? queue.shift() : undefined;
    if (kept != null) { out.push({ ...l, unitPrice: kept }); continue; }
    const cp = central.get(l.productId);
    if (!cp || !(cp.unitCost > 0)) return { ok: false, error: `${name} has no Head Office (Central Stock) price yet — Head Office must set its price before it can be received.` };
    const price = defaultCentralPriceIn({ centralUnitCost: cp.unitCost, centralCostCurrency: cp.currency }, currency, companyRate);
    if (price == null) return { ok: false, error: `${name}'s Head Office price is in ${cp.currency} and no company exchange rate is set to express it in ${currency} — Head Office must set the current exchange rate first.` };
    out.push({ ...l, unitPrice: price });
  }
  return { ok: true, lines: out };
}

// Branch Goods Settlement counterpart: a Branch Manager's lines carry NO unit value of their own —
// a line already on this record keeps its stored value (matched per product IN ORDER, like the
// dispatch lock above, so duplicates of a product never share one value by accident), every other
// line is left without one so the server applies its default (resolveBranchSettlementLineCosts: the
// current Central Stock price at the company rate, or an explicit error). The client's unitCost is
// discarded, never trusted.
export function lockSettlementUnitValues<L extends { productId: string | null; unitCost?: number }>(
  lines: L[],
  existingLines: { productId: string | null; unitCost: number }[],
): L[] {
  const stored = new Map<string, number[]>();
  for (const l of existingLines) if (l.productId && l.unitCost >= 0) (stored.get(l.productId) ?? stored.set(l.productId, []).get(l.productId)!).push(l.unitCost);
  return lines.map((l) => {
    const { unitCost: _ignored, ...rest } = l; void _ignored;
    const queue = l.productId ? stored.get(l.productId) : undefined;
    const kept = queue && queue.length ? queue.shift() : undefined;
    return (kept != null ? { ...rest, unitCost: kept } : rest) as L;
  });
}
