// DECLARATION CHARGES — which purchased units each APPROVED Declarer Dispatch is charged for (2026-11-30, "historical accounting integrity").
// PURE: no database, no clock. lib/declarers.ts loads the facts and is the only reader of this module for balances.
//
// THE RULE: a declaration obligation is ESTABLISHED when a dispatch is approved, and nothing recorded afterwards changes it.
//  · At approval the units dispatched are allocated to purchase layers (oldest business date first) and that allocation is STORED on the dispatch
//    (DeclarerDispatch.declarationAllocation) with each layer's declaration value, currency and saved rate. Unapproving clears it; approving again establishes it afresh.
//  · A dispatch approved before allocations were stored has none. It is derived from ONLY what had been recorded when it was approved (purchases and opening goods
//    created by then, not yet voided then) — so a purchase entered later, however far it is backdated, can never reach it. Nothing is written back (no backfill).
//  · Stock adjustments are inventory records, never declaration transactions: an adjustment never creates a charge (added units are not a charge layer) and never removes
//    one (a decrease uses up only Opening Goods, which carry no charge; purchased units stay chargeable to the dispatch that sends them).
//  · Editing an approved dispatch amends its allocation: goods it still carries keep the values already established; a smaller quantity releases the newest units; only added units are
//    allocated from what is available now.
//  · No purchased unit is ever charged twice: every allocation reduces its layer.

export type ChargeSource = "purchase" | "opening";
export type ChargeLayer = {
  declarerId: string; productId: string; source: ChargeSource; sourceId: string; /* the purchase (or opening row) */ id: string; /* the line: ordering only */
  date: Date; createdAt: Date; voidedAt: Date | null; quantity: number; declarationFee: number; currency: string; exchangeRate: number | null;
};
// One line of the stored snapshot (JSON): everything the charge needs, frozen.
export type ChargeAllocation = {
  lineId: string; productId: string; source: ChargeSource; sourceId: string; layerDate: string; quantity: number; declarationFee: number; currency: string; exchangeRate: number | null;
};
export type ChargeDispatch = {
  id: string; declarerId: string; date: Date; establishedAt: Date; createdAt: Date;
  lines: { id: string; productId: string; quantity: number }[]; stored: ChargeAllocation[] | null;
};
export type ChargeReduction = { id: string; declarerId: string; productId: string; quantity: number; createdAt: Date };
// One dispatch line's charge from one purchase layer. `date` = the dispatch's business date (when it becomes owed); `layerDate` = the purchase's date.
export type DeclarerCharge = { declarerId: string; productId: string; dispatchId: string; lineId: string; date: Date; layerDate: Date; quantity: number; declarationFee: number; amount: number; currency: string; exchangeRate: number | null };

type Open = ChargeLayer & { left: number };
const EPS = 1e-9;
const oldestFirst = (a: Open, b: Open) => a.date.getTime() - b.date.getTime() || a.createdAt.getTime() - b.createdAt.getTime() || a.declarationFee - b.declarationFee || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function drawLines(layers: Open[], dispatch: ChargeDispatch, available: (l: Open) => boolean): ChargeAllocation[] {
  const out: ChargeAllocation[] = [];
  for (const line of dispatch.lines) {
    let want = line.quantity;
    for (const l of layers) {
      if (want <= EPS) break;
      if (l.declarerId !== dispatch.declarerId || l.productId !== line.productId || !(l.left > EPS) || !available(l)) continue;
      const q = Math.min(want, l.left); l.left -= q; want -= q;
      out.push({ lineId: line.id, productId: line.productId, source: l.source, sourceId: l.sourceId, layerDate: l.date.toISOString(), quantity: q, declarationFee: l.declarationFee, currency: l.currency, exchangeRate: l.exchangeRate });
    }
    // Units no recorded layer covers (found stock added by an adjustment, or none at all) carry no declaration value: not charged, and never charged later.
  }
  return out;
}

// Replays every established fact in the order it was RECORDED, returning each approved dispatch's allocation and what is left of each layer.
export function resolveChargeAllocations(layers: ChargeLayer[], dispatches: ChargeDispatch[], reductions: ChargeReduction[]): { allocations: Map<string, ChargeAllocation[]>; open: Open[] } {
  const open: Open[] = layers.filter((l) => l.quantity > 0).map((l) => ({ ...l, left: l.quantity })).sort(oldestFirst);
  type Event = { at: number; c: number; id: string; dispatch?: ChargeDispatch; reduction?: ChargeReduction };
  const events: Event[] = [
    ...dispatches.map((d) => ({ at: d.establishedAt.getTime(), c: d.createdAt.getTime(), id: d.id, dispatch: d })),
    ...reductions.map((r) => ({ at: r.createdAt.getTime(), c: r.createdAt.getTime(), id: r.id, reduction: r })),
  ].sort((a, b) => a.at - b.at || a.c - b.c || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const allocations = new Map<string, ChargeAllocation[]>();
  for (const e of events) {
    const availableThen = (l: Open) => l.createdAt.getTime() <= e.at && (l.voidedAt === null || l.voidedAt.getTime() > e.at);
    if (e.reduction) {
      let want = e.reduction.quantity;
      for (const l of open) {
        if (want <= EPS) break;
        if (l.source !== "opening" || l.declarerId !== e.reduction.declarerId || l.productId !== e.reduction.productId || !(l.left > EPS) || !availableThen(l)) continue;
        const q = Math.min(want, l.left); l.left -= q; want -= q;
      }
      continue;
    }
    const d = e.dispatch!;
    if (!d.stored) { allocations.set(d.id, drawLines(open, d, availableThen)); continue; }
    allocations.set(d.id, d.stored);
    // Reserve the stored units on the layers they came from (same declaration value first; a later correction of the purchase's value still reserves the units).
    for (const a of d.stored) {
      let want = a.quantity;
      const from = open.filter((l) => l.declarerId === d.declarerId && l.productId === a.productId && l.source === a.source && l.sourceId === a.sourceId);
      for (const l of [...from.filter((x) => x.declarationFee === a.declarationFee), ...from.filter((x) => x.declarationFee !== a.declarationFee)]) {
        if (want <= EPS) break;
        const q = Math.max(0, Math.min(want, l.left)); l.left -= q; want -= q;
      }
    }
  }
  return { allocations, open };
}

// The allocation to store when `dispatch` is approved now: from the layers that are live and not yet used by any established dispatch.
export function allocateForApproval(layers: ChargeLayer[], others: ChargeDispatch[], reductions: ChargeReduction[], dispatch: ChargeDispatch): ChargeAllocation[] {
  const { open } = resolveChargeAllocations(layers, others.filter((d) => d.id !== dispatch.id), reductions);
  return drawLines(open, dispatch, (l) => l.voidedAt === null);
}

// The allocation after an approved dispatch was edited. `dispatch` carries the NEW lines; `previous` and `before` describe it as it was.
export function amendAllocation(previous: ChargeAllocation[], before: { productId: string; quantity: number }[], dispatch: ChargeDispatch, layers: ChargeLayer[], others: ChargeDispatch[], reductions: ChargeReduction[]): ChargeAllocation[] {
  const sum = (lines: { productId: string; quantity: number }[], productId: string) => lines.filter((l) => l.productId === productId).reduce((a, l) => a + l.quantity, 0);
  const products = [...new Set(dispatch.lines.map((l) => l.productId))];
  // 1. what stays established: the earliest-drawn units, up to the new quantity
  const kept: ChargeAllocation[] = [];
  for (const productId of products) {
    let room = sum(dispatch.lines, productId);
    for (const a of previous.filter((x) => x.productId === productId)) { const q = Math.min(a.quantity, room); if (q > EPS) { kept.push({ ...a, quantity: q }); room -= q; } }
  }
  // 2. only the ADDED quantity is drawn from the layers still unused
  const added = products.map((productId) => ({ id: productId, productId, quantity: sum(dispatch.lines, productId) - sum(before, productId) })).filter((l) => l.quantity > EPS);
  const held: ChargeDispatch = { ...dispatch, stored: kept };
  const extra = added.length === 0 ? [] : drawLines(resolveChargeAllocations(layers, [...others.filter((d) => d.id !== dispatch.id), held], reductions).open, { ...dispatch, lines: added }, (l) => l.voidedAt === null);
  // 3. attach every unit to the dispatch's current lines
  const out: ChargeAllocation[] = [];
  for (const productId of products) {
    const pool = [...kept, ...extra].filter((a) => a.productId === productId).map((a) => ({ ...a }));
    for (const line of dispatch.lines.filter((l) => l.productId === productId)) {
      let want = line.quantity;
      while (want > EPS && pool.length > 0) { const q = Math.min(want, pool[0].quantity); out.push({ ...pool[0], lineId: line.id, quantity: q }); want -= q; pool[0].quantity -= q; if (pool[0].quantity <= EPS) pool.shift(); }
    }
  }
  return out;
}

export function chargesFromAllocations(dispatches: ChargeDispatch[], allocations: Map<string, ChargeAllocation[]>): Map<string, DeclarerCharge[]> {
  const out = new Map<string, DeclarerCharge[]>();
  for (const d of dispatches) {
    for (const a of allocations.get(d.id) ?? []) {
      if (a.source !== "purchase" || !(a.declarationFee > 0)) continue;
      const list = out.get(d.declarerId) ?? [];
      list.push({ declarerId: d.declarerId, productId: a.productId, dispatchId: d.id, lineId: a.lineId, date: d.date, layerDate: new Date(a.layerDate), quantity: a.quantity, declarationFee: a.declarationFee, amount: a.quantity * a.declarationFee, currency: a.currency, exchangeRate: a.exchangeRate });
      out.set(d.declarerId, list);
    }
  }
  for (const list of out.values()) list.sort((a, b) => a.date.getTime() - b.date.getTime() || (a.dispatchId < b.dispatchId ? -1 : a.dispatchId > b.dispatchId ? 1 : 0));
  return out;
}

// A stored snapshot read back from JSON; anything malformed is treated as absent rather than guessed.
export function parseChargeAllocation(value: unknown): ChargeAllocation[] | null {
  if (!Array.isArray(value)) return null;
  const ok = value.every((a) => a && typeof a === "object" && typeof (a as ChargeAllocation).productId === "string" && typeof (a as ChargeAllocation).sourceId === "string"
    && typeof (a as ChargeAllocation).quantity === "number" && typeof (a as ChargeAllocation).declarationFee === "number" && typeof (a as ChargeAllocation).layerDate === "string");
  return ok ? (value as ChargeAllocation[]) : null;
}

// One comparable fingerprint of a dispatch's charge — used to refuse a change that would rewrite an established, derived charge.
export function chargeFingerprint(charges: DeclarerCharge[]): Map<string, string> {
  const rows = new Map<string, string[]>();
  for (const c of charges) { const list = rows.get(c.dispatchId) ?? []; list.push([c.productId, c.quantity, c.declarationFee, c.currency, c.exchangeRate ?? "", c.layerDate.toISOString()].join("|")); rows.set(c.dispatchId, list); }
  return new Map([...rows].map(([id, list]) => [id, list.sort().join(";")]));
}
