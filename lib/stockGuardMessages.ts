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
