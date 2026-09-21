"use client";
import { money } from "@/lib/format";

export type ExistingTransport = { id: string; transporterName: string; amount: number; currency: string; lineAllocated?: boolean };
export type TransportDraft = { transporterName: string; currency: "CDF" | "USD" };
export const EMPTY_TRANSPORT_DRAFT: TransportDraft = { transporterName: "", currency: "CDF" };

// The draft an edit form starts from: the identity of the source's own line-allocated Transport
// (see lib/lineTransport.ts), or a blank one in the source's currency.
export function transportDraftFrom(existing: ExistingTransport[] | undefined, fallbackCurrency: string): TransportDraft {
  const own = existing?.find((t) => t.lineAllocated);
  return own ? { transporterName: own.transporterName, currency: own.currency as "CDF" | "USD" } : { ...EMPTY_TRANSPORT_DRAFT, currency: fallbackCurrency as "CDF" | "USD" };
}

// WHO carried the goods and WHICH currency the products' Transport column is typed in — never a
// cost. The cost is entered per product line in the products table, and the amount owed to the
// transporter is the sum of those lines (one Transport obligation, paid from Suppliers →
// Transport). A plain field row, same as every other row in the Purchase / Declarer Dispatch forms.
export default function TransportSection({ existing = [], draft, onChange }: {
  existing?: ExistingTransport[]; draft: TransportDraft; onChange: (d: TransportDraft) => void;
}) {
  // Transport recorded on its own (the truck icon, or before transport was per product) is a
  // separate obligation that is NOT in the Transport column — said out loud so it is never
  // re-entered on the lines by mistake.
  const separate = existing.filter((t) => !t.lineAllocated);
  return (
    <>
      <div className="field-row">
        <div className="fg"><label className="field-label">Transporter (optional)</label>
          <input className="field" value={draft.transporterName} onChange={(e) => onChange({ ...draft, transporterName: e.target.value })} placeholder="e.g. Kambale Transport" /></div>
        <div className="fg" style={{ maxWidth: 170 }}><label className="field-label">Transport currency</label>
          <select className="field" value={draft.currency} onChange={(e) => onChange({ ...draft, currency: e.target.value as "CDF" | "USD" })}><option value="CDF">CDF</option><option value="USD">USD</option></select></div>
      </div>
      {separate.length > 0 && (
        <div style={{ fontSize: 11.5, color: "var(--muted)", margin: "-10px 0 16px" }}>
          Already recorded separately (not part of the Transport column): {separate.map((t) => `${t.transporterName || "Transporter not specified"} ${money(t.amount, t.currency as "CDF" | "USD")}`).join(" · ")}.
        </div>
      )}
    </>
  );
}
