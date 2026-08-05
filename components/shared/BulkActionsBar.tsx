// Shown above a table once ≥1 row is selected via useRowSelection — the action buttons
// themselves (children) are supplied per-table since valid bulk operations differ by module
// (only wrap an existing single-row Server Action, never invent new business logic).
export default function BulkActionsBar({ count, onClear, children }: {
  count: number;
  onClear: () => void;
  children: React.ReactNode;
}) {
  if (count === 0) return null;
  return (
    <div className="card bulk-actions-bar" style={{ display: "flex", alignItems: "center", gap: 10, padding: "10px 16px", marginBottom: 10, background: "var(--brand-tint)", borderColor: "var(--brand)" }}>
      <span style={{ fontSize: 13, fontWeight: 650 }}>{count} selected</span>
      <div style={{ display: "flex", gap: 8, marginLeft: "auto" }}>
        {children}
        <button className="btn" onClick={onClear}>Clear</button>
      </div>
    </div>
  );
}
