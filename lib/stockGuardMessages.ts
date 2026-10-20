// The ONE wording for "this change would take Declarer Stock negative" (owner rule, 2026-10-19 —
// standardized across every entry point: Supplier Purchase void ("Delete purchase"), Supplier
// Purchase edit, Opening Goods reduction/removal). Pure: no database, no React; the server guards
// (lib/distribution.ts checkDeclarerStockReduction) build the text here, and every dialog shows it
// verbatim — product name, available quantity and the quantity the change would remove are always
// the SERVER's figures, never the client's. Several affected products: one standardized sentence per
// product, newline-separated (the dialogs render with `white-space: pre-line`).
import { fmt } from "./format";

export type DeclarerStockShortfall = { productName: string; available: number; removing: number };

// Quantities print like the Central Stock guard's: whole numbers bare, decimals to 2 places (never
// IEEE residue like 0.30000000000000004).
export function qtyText(n: number): string { return fmt(n, Number.isInteger(n) ? 0 : 2); }

export function declarerStockNegativeMessage(s: DeclarerStockShortfall): string {
  return `Cannot save this change — ${s.productName} would go negative in Declarer Stock (available: ${qtyText(s.available)}, this change would remove ${qtyText(s.removing)}). Some of this purchase's stock has likely already been dispatched to Central Stock.`;
}

export function declarerStockNegativeMessages(list: DeclarerStockShortfall[]): string | null {
  if (list.length === 0) return null;
  return list.map(declarerStockNegativeMessage).join("\n");
}

// ---- "What can I do about it?" (2026-10-19 "make Supplier Purchases deletable") ----
// The negative-stock refusal above says WHY a purchase can't be reversed; these say WHAT the
// supported reversal workflow is. Shown by the Delete Purchase dialog underneath the refusal,
// never merged into it (the refusal wording is pinned). Pure text builders — the server passes
// the dispatches it found (authoritative numbers/dates/quantities), nothing is guessed here.
export type DispatchRef = { number: string; date: string; lines: { productName: string; quantity: number; unit?: string | null }[] };

export function declarerDispatchReversalHint(dispatches: DispatchRef[]): string {
  if (dispatches.length === 0) {
    return "The stock this purchase added has since left Declarer Stock. Reverse the Declarer Dispatch(es) that moved it to Central Stock first (Inventory → Declarer Dispatch: unapprove, then delete), then delete this purchase. Nothing has been changed.";
  }
  const list = dispatches.map((d) => `${d.number} (${d.date}: ${d.lines.map((l) => `${l.productName} ${qtyText(l.quantity)}${l.unit ? ` ${l.unit}` : ""}`).join(", ")})`).join("; ");
  const one = dispatches.length === 1;
  return `This stock was moved to Central Stock by Declarer Dispatch ${list}. To reverse this purchase, first unapprove ${one ? "that dispatch" : "those dispatches"} on Inventory → Declarer Dispatch (allowed only while Central Stock still holds those goods), delete ${one ? "it" : "them"} if ${one ? "it is" : "they are"} no longer wanted, then delete this purchase. Nothing has been changed.`;
}

export const CENTRAL_STOCK_REVERSAL_HINT = "Central Stock no longer holds enough of this product because of later Goods Dispatches, Customer Sales, Goods Settlements or Stock Adjustments. Reverse or correct those records first, then delete this purchase. Nothing has been changed.";
