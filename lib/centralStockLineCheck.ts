// Client-side mirror of the Central Stock availability gate (checkCentralStockAvailability,
// lib/distribution.ts) for the Goods Dispatch and Goods Settlement forms: the SAME rule
// (0 < requested ≤ available, lines for one product summed) over the availability figures the
// form fetched from the canonical reader, so the user sees "Available: 25" and an exact
// "Insufficient central stock. Available: 25. Requested: 30." before submitting. A courtesy only —
// the server re-checks inside its locked transaction and is the rule.
import { fmt } from "./format";

export type CentralStockLineInput = { productId: string | null; productName: string; quantity: number };
export const CENTRAL_STOCK_NOT_AVAILABLE_TEXT = "Insufficient central stock. This product is not currently available in central stock.";

const qty = (n: number) => fmt(n, Number.isInteger(n) ? 0 : 2);

export function availableText(available: number | undefined, unit?: string): string {
  if (available === undefined) return "Available: …";
  return `Available: ${qty(available)}${unit ? ` ${unit}` : ""}`;
}

// The "In Central Stock" hint under a product on the Supplier → New Purchase form (2026-10-29): purely informational — a purchase ADDS
// stock, so nothing here ever blocks it, and the figure is the product's on-hand quantity, never the quantity being entered.
// `available` is productId → canonical Central Stock quantity (getCentralStockAvailability), null while loading, "error" when the
// read failed. Returns null when there is nothing to say (no product typed/picked yet).
export type PurchaseStockHint = { text: string; tone: "ok" | "zero" | "muted" };
export function purchaseStockHint(
  line: { productId: string | null; productName: string }, available: Record<string, number> | null | "error", unit?: string,
): PurchaseStockHint | null {
  if (!line.productId) return line.productName.trim() ? { text: "Not a registered product — no Central Stock figure", tone: "muted" } : null;
  if (available === "error") return { text: "Central Stock: unavailable", tone: "muted" };
  if (available === null) return { text: "In Central Stock: …", tone: "muted" };
  const onHand = available[line.productId];
  // A registered product with no stock movement at all is 0 on hand (the same reading as the Goods Dispatch form).
  const n = onHand === undefined ? 0 : onHand;
  const u = unit ? ` ${unit}` : "";
  return n <= 1e-9 ? { text: `In Central Stock: 0${u} — none available`, tone: "zero" } : { text: `In Central Stock: ${qty(n)}${u}`, tone: "ok" };
}

// The message for ONE line, given every line (same-product lines share one available figure).
// `available` is productId → canonical Central Stock quantity; undefined while loading = no verdict.
export function centralStockLineIssue(
  line: CentralStockLineInput, lines: CentralStockLineInput[], available: Record<string, number> | null, unit?: string,
): string | null {
  if (!line.productName.trim() && !(line.quantity > 0)) return null;
  if (!line.productId) return line.productName.trim() ? CENTRAL_STOCK_NOT_AVAILABLE_TEXT : null;
  if (!available) return null;
  const onHand = available[line.productId] ?? 0;
  if (onHand <= 1e-9) return CENTRAL_STOCK_NOT_AVAILABLE_TEXT;
  const requested = lines.filter((l) => l.productId === line.productId).reduce((a, l) => a + (l.quantity > 0 ? l.quantity : 0), 0);
  if (requested - onHand > 1e-9) return `Insufficient central stock. Available: ${qty(onHand)}${unit ? ` ${unit}` : ""}. Requested: ${qty(requested)}${unit ? ` ${unit}` : ""}.`;
  return null;
}

// The first blocking message across every line, or null when the whole set fits.
export function centralStockLinesIssue(lines: CentralStockLineInput[], available: Record<string, number> | null): string | null {
  for (const l of lines) { const issue = centralStockLineIssue(l, lines, available); if (issue) return issue; }
  return null;
}
