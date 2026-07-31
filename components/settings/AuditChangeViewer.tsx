"use client";
import { useState } from "react";
import Icon from "@/components/shared/Icon";

// Renders the "field: old → new" diff between a log's previousValues/newValues JSON snapshots.
// previous=null (a creation) shows every field as "— → value"; both present shows only the
// fields that actually changed, so an edit that only touched notes doesn't drown that in
// unrelated unchanged fields.
function diffRows(previousJson: string | null, newJson: string | null): [string, string, string][] {
  const previous: Record<string, unknown> = previousJson ? JSON.parse(previousJson) : {};
  const next: Record<string, unknown> = newJson ? JSON.parse(newJson) : {};
  const keys = Array.from(new Set([...Object.keys(previous), ...Object.keys(next)]));
  const rows: [string, string, string][] = [];
  for (const key of keys) {
    const before = previous[key];
    const after = next[key];
    if (previousJson && JSON.stringify(before) === JSON.stringify(after)) continue; // only the changed fields, when there's something to compare against
    rows.push([key, before === undefined ? "—" : String(before), after === undefined ? "—" : String(after)]);
  }
  return rows;
}

export default function AuditChangeViewer({ action, entity, previousValues, newValues }: { action: string; entity: string; previousValues: string | null; newValues: string | null }) {
  const [open, setOpen] = useState(false);
  const rows = diffRows(previousValues, newValues);
  if (rows.length === 0) return null;

  return (
    <>
      <button className="mini-btn" onClick={() => setOpen(true)}>View changes</button>
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 480 }}>
            <div className="modal-head"><Icon name="report" size={20} stroke={2} /><h3 style={{ textTransform: "capitalize" }}>{action} — {entity}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="review-block">
                {rows.map(([field, before, after]) => (
                  <div className="review-line" key={field}>
                    <span className="rl">{field}</span>
                    <span className="rv">{previousValues ? <>{before} → <b>{after}</b></> : <b>{after}</b>}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="modal-foot"><button className="btn btn-primary" onClick={() => setOpen(false)}>Close</button></div>
          </div>
        </div>
      )}
    </>
  );
}
