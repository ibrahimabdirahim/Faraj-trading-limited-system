// DECLARER STOCK — the unified "Cost & Movement History" of ONE declarer's ONE product (2026-11-19, presentation only).
// PURE: no database, no clock, no rate lookup. It only RE-ARRANGES what getDeclarerProductStockDetail already returns (the FIFO replay's layers and consumptions, the purchase / dispatch / adjustment records):
// every movement becomes exactly ONE row in the replay's own order (business date, inflows before outflows on the same date, then the record's position), with a running balance. Nothing is recomputed:
// quantities, landed costs, layer remainders and consumptions are copied from the authoritative detail; a cost that does not exist stays null (never 0, never invented).
import type { DeclarerProductStockDetail } from "./declarers";

export type MovementType = "opening" | "purchase" | "adjustment-in" | "dispatch" | "adjustment-out" | "dispatch-pending";
export type MovementFilter = "all" | "in" | "out" | "adjustments";

export type LayerCost = { purchase: number; declarationFee: number; transport: number; landed: number; currency: string; exchangeRate: number | null; costKnown: boolean; originalQuantity: number; remaining: number; valueRemaining: number };
export type Consumed = { layerKey: string; layerDate: string; layerLabel: string; quantity: number; landedUnitCost: number; currency: string; costKnown: boolean };
export type MovementRow = {
  key: string; date: string; type: MovementType; tone: "in" | "out" | "neutral";
  description: string; notes: string;
  driverName: string;              // dispatch rows: the dispatch's driver ("" = none recorded, and every non-dispatch row)
  stockIn: number; stockOut: number;
  running: number;                 // stock quantity after this movement (pending dispatches have no stock effect: they repeat the previous balance)
  layer: LayerCost | null;         // inflow rows: the cost layer this movement created (with what is left of it)
  consumed: Consumed[];            // outflow rows: the FIFO layers it consumed, oldest first
  uncostedOut: number;             // outflow quantity no costed layer covered (deficit / uncosted units) — shown, never valued
};

const dayOf = (d: Date | string) => (typeof d === "string" ? d : `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`); // business dates are stored UTC-midnight anchored (the same reading lib/format fmtDateInput uses)

export function buildMovementHistory(detail: DeclarerProductStockDetail): MovementRow[] {
  const layerByKey = new Map(detail.layers.map((l) => [l.key, l]));
  const labelOf = (l: DeclarerProductStockDetail["layers"][number]) => (l.kind === "purchase" ? `${l.supplierName}${l.invoiceNumber ? ` · ${l.invoiceNumber}` : ""}` : l.kind === "opening" ? "Opening goods" : "Stock adjustment (+)");
  const layerCost = (l: DeclarerProductStockDetail["layers"][number]): LayerCost => ({ purchase: l.unitCost, declarationFee: l.declarationFee, transport: l.transportCost, landed: l.landedUnitCost, currency: l.currency, exchangeRate: l.landedRate ?? l.exchangeRate, costKnown: l.costKnown, originalQuantity: l.originalQuantity, remaining: l.remaining, valueRemaining: l.valueRemaining });
  const consumedOf = (list: { layerKey: string; quantity: number; landedUnitCost: number; currency: string }[]): Consumed[] => list.map((c) => {
    const l = layerByKey.get(c.layerKey);
    return { layerKey: c.layerKey, layerDate: l?.date ?? "", layerLabel: l ? labelOf(l) : "", quantity: c.quantity, landedUnitCost: c.landedUnitCost, currency: c.currency, costKnown: l?.costKnown ?? true };
  });

  type Draft = Omit<MovementRow, "running"> & { order: 0 | 1; seq: number };
  const drafts: Draft[] = []; let seq = 0;
  // inflows = the FIFO layers (opening goods, every purchase line, every positive adjustment) — each is exactly one row
  for (const l of detail.layers) {
    const type: MovementType = l.kind === "opening" ? "opening" : l.kind === "purchase" ? "purchase" : "adjustment-in";
    const adj = l.kind === "adjustment" ? detail.adjustments.find((a) => `adjustment:${a.id}` === l.key) : undefined;
    drafts.push({ key: l.key, date: l.date, type, tone: type === "adjustment-in" ? "neutral" : "in", description: l.kind === "adjustment" ? (adj?.reason ?? "Stock adjustment (+)") : labelOf(l), notes: adj?.notes ?? "", driverName: "", stockIn: l.originalQuantity, stockOut: 0, layer: layerCost(l), consumed: [], uncostedOut: 0, order: 0, seq: seq++ });
  }
  // outflows = approved dispatch lines + negative adjustments; a PENDING dispatch has no stock effect (listed, never counted)
  for (const d of detail.dispatches) {
    const approved = d.status === "approved"; const lineId = d.lineId;
    const consumed = approved ? consumedOf(detail.layerConsumptions.filter((c) => c.dispatchLineId === lineId)) : [];
    const covered = consumed.reduce((a, c) => a + c.quantity, 0);
    drafts.push({ key: `dispatch:${lineId}`, date: dayOf(d.date), type: approved ? "dispatch" : "dispatch-pending", tone: approved ? "out" : "neutral", description: d.reference || "Dispatch", driverName: d.driverName?.trim() ?? "", notes: approved ? "" : "Pending — no stock effect yet", stockIn: 0, stockOut: approved ? d.quantity : 0, layer: null, consumed, uncostedOut: approved ? Math.max(0, d.quantity - covered) : 0, order: 1, seq: seq++ });
  }
  for (const a of detail.adjustments) {
    if (!(a.quantity < 0)) continue;
    const consumed = consumedOf(detail.adjustmentConsumptions.filter((c) => c.adjustmentId === a.id)); const covered = consumed.reduce((x, c) => x + c.quantity, 0);
    drafts.push({ key: `adjustment:${a.id}`, date: dayOf(a.date), type: "adjustment-out", tone: "neutral", description: a.reason, notes: a.notes, driverName: "", stockIn: 0, stockOut: -a.quantity, layer: null, consumed, uncostedOut: Math.max(0, -a.quantity - covered), order: 1, seq: seq++ });
  }
  drafts.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0) || x.order - y.order || x.seq - y.seq);
  let running = 0;
  return drafts.map((d) => { running += d.stockIn - d.stockOut; const { order, seq: position, ...row } = d; void order; void position; return { ...row, running: running + 0 }; });
}

export const MOVEMENT_TYPE_LABEL: Record<MovementType, string> = { opening: "Opening Stock", purchase: "Purchase", "adjustment-in": "Adjustment (+)", dispatch: "Dispatch", "adjustment-out": "Adjustment (−)", "dispatch-pending": "Dispatch (pending)" };

export function filterMovements(rows: MovementRow[], f: MovementFilter): MovementRow[] {
  if (f === "all") return rows;
  if (f === "in") return rows.filter((r) => r.type === "opening" || r.type === "purchase");
  if (f === "out") return rows.filter((r) => r.type === "dispatch" || r.type === "dispatch-pending");
  return rows.filter((r) => r.type === "adjustment-in" || r.type === "adjustment-out");
}
