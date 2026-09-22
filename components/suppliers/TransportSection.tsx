"use client";
import { money } from "@/lib/format";

export type ExistingTransport = { id: string; transporterName: string; amount: number; currency: string; lineAllocated?: boolean };
export type TransportDraft = { transporterName: string; currency: "CDF" | "USD" };
export const EMPTY_TRANSPORT_DRAFT: TransportDraft = { transporterName: "", currency: "CDF" };

// The draft an edit form starts from: the identity of the source's own line-allocated Transport
// (see lib/lineTransport.ts), or a blank one in the source's currency. Still used by
// RecordPurchaseForm/DeclarerDispatchForm to seed their own `transportDraft` state — that state's
// `currency` still labels the per-line Transport column (transportCurrency prop) and its
// `transporterName`/`currency` are still what gets saved onto the line-allocated Transport record
// (see each form's own `save()`) — only the INPUTS for picking them (below) were removed
// (2026-09-22 "remove Transporter/Transport currency from Purchase and Declarer Dispatch forms");
// transporterName now simply stays blank and currency stays the source's own currency unless
// edited later through the dedicated Transport workflow (Suppliers → Transport).
export function transportDraftFrom(existing: ExistingTransport[] | undefined, fallbackCurrency: string): TransportDraft {
  const own = existing?.find((t) => t.lineAllocated);
  return own ? { transporterName: own.transporterName, currency: own.currency as "CDF" | "USD" } : { ...EMPTY_TRANSPORT_DRAFT, currency: fallbackCurrency as "CDF" | "USD" };
}

// Informational only (2026-09-22 — the Transporter/Transport currency INPUTS this component used
// to render were removed from the Purchase / Declarer Dispatch forms: picking a transporter and
// its currency now happens exclusively through the dedicated Transport workflow, Suppliers →
// Transport, never inline here). Still surfaces any Transport recorded SEPARATELY from the
// product-line column (the truck icon, or a row saved before per-line transport existed) so it is
// never mistaken for something these forms could re-enter.
export default function TransportSection({ existing = [] }: { existing?: ExistingTransport[] }) {
  const separate = existing.filter((t) => !t.lineAllocated);
  if (separate.length === 0) return null;
  return (
    <div style={{ fontSize: 11.5, color: "var(--muted)", margin: "0 0 16px" }}>
      Already recorded separately (not part of the Transport column): {separate.map((t) => `${t.transporterName || "Transporter not specified"} ${money(t.amount, t.currency as "CDF" | "USD")}`).join(" · ")}.
    </div>
  );
}
