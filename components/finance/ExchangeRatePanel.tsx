"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { fmt } from "@/lib/format";
import { formatLocalDate } from "@/lib/timezone";
import { setExchangeRate } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import type { ExchangeRateRow } from "@/lib/currencySettlement";

// The CDF<->USD rate branch-level cross-currency settlement looks up (see
// lib/currencySettlement.ts) — append-only by design: "Update Rate" always adds a new current
// row, never edits an old one, so an already-approved settlement's own snapshotted rate can
// never be rewritten by a later change here (see ExchangeRate's own schema comment).
// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
const SORTERS = {
  date: (r: ExchangeRateRow) => new Date(r.effectiveAt).getTime(), rate: (r: ExchangeRateRow) => r.rate,
  user: (r: ExchangeRateRow) => r.createdByName, notes: (r: ExchangeRateRow) => r.notes,
};

export default function ExchangeRatePanel({ current, history, canEdit, tz }: {
  current: ExchangeRateRow | null; history: ExchangeRateRow[]; canEdit: boolean; tz: string;
}) {
  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(history, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [rate, setRate] = useState(current ? String(current.rate) : "");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [showHistory, setShowHistory] = useState(false);

  async function save() {
    const n = Number(rate);
    if (!Number.isFinite(n) || n <= 0) { toast("Invalid rate", "Enter a valid exchange rate.", "err"); return; }
    setSaving(true);
    try {
      const res = await setExchangeRate(n, notes);
      if (res.ok) { toast("Exchange rate updated", `1 USD = ${fmt(n)} CDF`); setEditing(false); setNotes(""); router.refresh(); }
      else toast("Could not update rate", res.error, "err");
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Something went wrong", "Please try again.", "err");
    } finally { setSaving(false); }
  }

  return (
    <div className="card" style={{ padding: 18, marginTop: 16 }}>
      <div className="card-head" style={{ padding: 0, marginBottom: 14 }}>
        <div><h3>Exchange Rate</h3><div className="sub">FC per $1 — the central rate forms prefill and USD valuations fall back to when a record has no rate of its own; never a fixed/assumed rate. Saved transactions keep the rate they were recorded with.</div></div>
        {canEdit && !editing && <button className="btn btn-primary" onClick={() => setEditing(true)}><Icon name="edit" className="ico" size={15} />Update Rate</button>}
      </div>

      {editing ? (
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
          <div className="fg" style={{ maxWidth: 220 }}>
            <label className="field-label">1 USD = ? CDF</label>
            <div className="cur-input"><span className="pre">CDF</span><input className="num" inputMode="numeric" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="2850" /></div>
          </div>
          <div className="fg" style={{ flex: 1, minWidth: 200 }}>
            <label className="field-label">Notes (optional)</label>
            <input className="field" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. bureau de change quote" />
          </div>
          <button className="btn" onClick={() => setEditing(false)}>Cancel</button>
          <button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : "Save new rate"}</button>
        </div>
      ) : (
        <>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(160px,1fr))", gap: 14 }}>
            <div>
              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", letterSpacing: ".04em" }}>USD → CDF</div>
              <div className="num" style={{ fontSize: 20, fontWeight: 700, marginTop: 4 }}>{current ? `1 USD = ${fmt(current.rate)} CDF` : "Not set"}</div>
            </div>
            {current && (
              <>
                <div>
                  <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", letterSpacing: ".04em" }}>CDF → USD</div>
                  <div className="num" style={{ fontSize: 14, marginTop: 4, color: "var(--text-2)" }}>1 CDF = {(1 / current.rate).toFixed(6)} USD</div>
                </div>
                <div>
                  <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", textTransform: "uppercase", letterSpacing: ".04em" }}>Last Updated</div>
                  <div style={{ fontSize: 13, marginTop: 4 }}>{formatLocalDate(current.effectiveAt, tz)}</div>
                  <div className="t-sub">by {current.createdByName}</div>
                </div>
              </>
            )}
          </div>
          {!current && <div style={{ fontSize: 12.5, color: "var(--muted)", marginTop: 10 }}>No exchange rate has been set yet — set one so forms can prefill it and CDF records without their own rate can be valued; until then they stay unconverted.</div>}
          {history.length > 0 && (
            <button className="mini-btn" style={{ marginTop: 14 }} onClick={() => setShowHistory((v) => !v)}>{showHistory ? "Hide" : "Show"} rate history ({history.length})</button>
          )}
          {showHistory && (
            <div className="table-wrap" style={{ marginTop: 10, border: "1px solid var(--border)", borderRadius: 10 }}>
              <table>
                <thead><tr>{h("Effective", "date")}{h("Rate (FC per $1)", "rate")}<th>Previous</th>{h("Updated by", "user")}{h("Notes", "notes")}</tr></thead>
                <tbody>
                  {sorted.map((row) => (
                    <tr key={row.id}>
                      <td className="num">{formatLocalDate(row.effectiveAt, tz)}</td>
                      <td className="num">{fmt(row.rate)}</td>
                      <td className="num t-sub">{(() => { const i = history.findIndex((x) => x.id === row.id); const prev = history[i + 1]; return prev ? fmt(prev.rate) : "—"; })()}</td>
                      <td className="t-sub">{row.createdByName}</td>
                      <td className="t-sub">{row.notes || "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
