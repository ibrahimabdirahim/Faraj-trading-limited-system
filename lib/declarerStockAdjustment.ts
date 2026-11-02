// Declarer Stock Adjustment (2026-11-02) — the pure rules, client-safe (no Prisma): the reason list and the validation both the form (live) and the server action
// (authoritative) run. A Declarer Stock Adjustment is a signed QUANTITY correction of one declarer's stock of one product; it never touches a unit cost, a
// purchase, a payment, an expense, cash or Central Stock (see DeclarerStockAdjustment in schema.prisma).
export const DECLARER_ADJUSTMENT_REASONS = [
  "Physical count correction",
  "Damaged goods",
  "Lost / missing goods",
  "Theft",
  "Spoilage / expiry",
  "Found goods",
  "Data entry correction",
  "Other",
] as const;
export type DeclarerAdjustmentReason = (typeof DECLARER_ADJUSTMENT_REASONS)[number];

export const DECLARER_ADJUSTMENT_NOTES_MAX = 1000;

export type DeclarerAdjustmentFields = { declarerId: string; productId: string; direction: "increase" | "decrease"; quantity: number; reason: string; notes: string; date: string };

// The signed quantity stored on the record: positive adds stock, negative removes it. `quantity` is always entered as a positive amount; the direction is explicit.
export function signedAdjustmentQuantity(direction: "increase" | "decrease", quantity: number): number {
  return direction === "decrease" ? -Math.abs(quantity) : Math.abs(quantity);
}

// Returns the first problem, or null. `available` is the declarer's CURRENT on-hand quantity of the product (the same getDeclarerStockMap figure every other
// Declarer Stock screen shows) — a decrease may never take it below zero. No Math.abs on the available figure, no silent clamping: refused with the numbers.
export function declarerAdjustmentError(f: DeclarerAdjustmentFields, available: number, productName = "this product", unit = "units"): string | null {
  if (!f.declarerId) return "Select the declarer.";
  if (!f.productId) return "Select the product.";
  if (f.direction !== "increase" && f.direction !== "decrease") return "Choose whether the adjustment increases or decreases stock.";
  if (!Number.isFinite(f.quantity) || f.quantity <= 0) return "Enter an adjustment quantity greater than zero.";
  if (!(DECLARER_ADJUSTMENT_REASONS as readonly string[]).includes(f.reason)) return "Select the adjustment reason.";
  if (f.reason === "Other" && !f.notes.trim()) return "Explain the adjustment in the notes when the reason is Other.";
  if (f.notes.length > DECLARER_ADJUSTMENT_NOTES_MAX) return `Notes can be at most ${DECLARER_ADJUSTMENT_NOTES_MAX} characters.`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date)) return "Enter the adjustment date.";
  if (f.direction === "decrease" && f.quantity > available + 1e-9) {
    return `Cannot remove ${f.quantity} ${unit} of ${productName}: only ${available} ${unit} ${available === 1 ? "is" : "are"} on hand for this declarer. Declarer Stock cannot go negative.`;
  }
  return null;
}
