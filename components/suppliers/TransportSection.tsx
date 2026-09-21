"use client";
import { money } from "@/lib/format";

export type ExistingTransport = { id: string; transporterName: string; amount: number; currency: string };
export type TransportDraft = { transporterName: string; amount: string; currency: "CDF" | "USD" };
export const EMPTY_TRANSPORT_DRAFT: TransportDraft = { transporterName: "", amount: "", currency: "CDF" };

// The Transport section shown INSIDE the Purchase and Declarer Dispatch forms. What's typed here
// is saved as its own separate Transport obligation (createInlineTransport, app/actions.ts) —
// never added into the purchase/dispatch total, and no cash moves until it's paid from the
// Transport tab. Once the source already has a Transport, it's shown read-only instead of inputs,
// so re-saving an edited form can never duplicate the obligation.
export default function TransportSection({ existing = [], draft, onChange, sourceLabel }: {
  existing?: ExistingTransport[]; draft: TransportDraft; onChange: (d: TransportDraft) => void; sourceLabel: "purchase" | "dispatch";
}) {
  return (
    <div className="card" style={{ padding: 12, marginBottom: 16, background: "var(--surface-2)" }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: ".04em", marginBottom: 8 }}>TRANSPORT DETAILS</div>
      {existing.length > 0 ? (
        <>
          {existing.map((t) => (
            <div key={t.id} className="review-line" style={{ padding: "3px 0", border: "none" }}>
              <span className="rl">{t.transporterName || "Transporter not specified"}</span>
              <span className="rv num">{money(t.amount, t.currency as "CDF" | "USD")}</span>
            </div>
          ))}
          <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 6 }}>Already recorded — pay or review it from Suppliers → Transport.</div>
        </>
      ) : (
        <>
          <div className="field-row" style={{ marginBottom: 0 }}>
            <div className="fg"><label className="field-label">Transporter (optional)</label>
              <input className="field" value={draft.transporterName} onChange={(e) => onChange({ ...draft, transporterName: e.target.value })} placeholder="e.g. Kambale Transport" /></div>
            <div className="fg" style={{ maxWidth: 170 }}><label className="field-label">Transport cost</label>
              <div className="cur-input"><span className="pre">{draft.currency === "USD" ? "$" : "FC"}</span><input className="num" inputMode="numeric" value={draft.amount} onChange={(e) => onChange({ ...draft, amount: e.target.value })} placeholder="0" /></div></div>
            <div className="fg" style={{ maxWidth: 110 }}><label className="field-label">Currency</label>
              <select className="field" value={draft.currency} onChange={(e) => onChange({ ...draft, currency: e.target.value as "CDF" | "USD" })}><option value="CDF">CDF</option><option value="USD">USD</option></select></div>
          </div>
          <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 6 }}>
            Recorded as a separate amount owed to the transporter — it is not added to this {sourceLabel}&apos;s total. Leave at 0 if there is no transport.
          </div>
        </>
      )}
    </div>
  );
}
