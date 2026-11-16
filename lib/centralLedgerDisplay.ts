// CENTRAL STOCK MOVEMENT LEDGER — presentation helpers (2026-11-17 redesign). PURE: no database, no calculation.
// The ledger's eight columns are Date | Movement / Source | Received | Dispatched | Balance | Value | Reference / Details | Recorded By. Every figure still comes from
// getProductTransactionHistoryPage (lib/distribution.ts): `received`, `dispatched` and `balance` are its deterministic running balance; these helpers only decide HOW a row is
// worded and where its quantity is shown. Nothing here recalculates a quantity, a value or a balance, and no database field is removed — the old Type, Branch, Qty and Notes
// remain on the row object and are offered as the row's hover detail.
import type { ProductTransactionRow } from "./distribution";

const isCentralName = (s: string | null) => !s || /^central stock$/i.test(s.trim());
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

// "Supplier Purchase — supplier", "Declarer Transfer — declarer", "Branch Return — branch", "Goods Dispatched — branch", "Customer Sale — customer", "Stock Adjustment — reason",
// "Opening Stock — Opening Quantity", "Set New Price — Price Updated". A record that does NOT move Central Stock (pending / unapproved, or a branch-level record) keeps its own wording and
// names the branch it belongs to; nothing is inferred.
export function ledgerMovement(r: ProductTransactionRow): string {
  if (r.priceChange) return "Set New Price — Price Updated";
  if (r.source) return r.source;
  return isCentralName(r.branchName) ? r.label : `${r.label} — ${r.branchName}`;
}

// Reference / Details = the transaction reference plus any supporting text, with anything the Movement / Source cell already says left out (no repeated type, party or branch).
export function ledgerDetails(r: ProductTransactionRow): string {
  const movement = norm(ledgerMovement(r));
  const parts: string[] = [];
  const push = (raw: string | null | undefined) => {
    for (const seg of String(raw ?? "").split(" · ")) {
      const s = seg.trim(); if (!s || s === "—") continue;
      if (movement.includes(norm(s))) continue;                                           // already in Movement / Source
      const arrow = s.split("→").map((x) => x.trim()); if (arrow.length === 2 && arrow[1] && movement.includes(norm(arrow[1])) && isCentralName(arrow[0])) continue;   // "Central Stock → Luilu 1" when the movement already names Luilu 1
      if (!parts.some((p) => norm(p) === norm(s))) parts.push(s);
    }
  };
  push(r.reference);
  if (r.priceChange && r.branchName && !isCentralName(r.branchName)) push(r.branchName);   // a declarer-pool price: say whose
  push(r.notes);
  return parts.length ? parts.join(" · ") : "—";
}

// Where the quantity goes. A COUNTED row shows the ledger's own received / dispatched; a row that is not part of the Central balance (pending, unapproved, branch-level) still shows its
// quantity — greyed, never in the balance — so no record is hidden. A price event moved nothing.
export function ledgerQuantities(r: ProductTransactionRow): { received: number | null; dispatched: number | null; counted: boolean; moved: boolean } {
  if (r.priceChange) return { received: null, dispatched: null, counted: false, moved: false };
  if (r.balance != null) return { received: r.received ?? null, dispatched: r.dispatched ?? null, counted: true, moved: true };
  const q = r.quantity;
  return { received: q > 0 ? q : null, dispatched: q < 0 ? -q : null, counted: false, moved: q !== 0 };
}

// The old Type / Branch / Qty / Notes, kept reachable as the row's hover text.
export function ledgerRowTitle(r: ProductTransactionRow): string {
  const bits = [`Type: ${r.label}`, r.branchName ? `Branch: ${r.branchName}` : "", r.priceChange ? "" : `Quantity: ${r.quantity}`, r.reference ? `Reference: ${r.reference}` : "", r.notes ? `Notes: ${r.notes}` : "", r.balance == null && !r.priceChange ? "Not counted in the Central Stock balance" : ""];
  return bits.filter(Boolean).join(" · ");
}
