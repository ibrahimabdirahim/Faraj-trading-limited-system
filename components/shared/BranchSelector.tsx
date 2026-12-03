"use client";
import { BRANCH_MONEY_NOTE } from "@/lib/paymentTreatment";

// Presentation = the Supplier Payment form's own branch field (2026-12-03): a plain `fg` with a 16px bottom margin, the standard `.field` select, and the explanatory note only once a branch is chosen.
// THE one branch selector for "who paid" fields (2026-12-03): Transport Payment, Driver Other Payment and General Expense all render THIS component, so the control, the labels, the default option
// ("None — company cash (Available Cash)"), the selected-value display, the loading / error states and the explanatory note are identical everywhere. Presentational only: the options are the caller's own
// active branches (type "branch", branch-permission scoped, ordered by sortOrder) — see PaidByBranchField, which loads them from the one server query every form shares.
export const COMPANY_CASH_OPTION_LABEL = "None — company cash (Available Cash)";

export default function BranchSelector({ branches, value, onChange, label = "Paid by branch (optional)", disabled, loading, error, id, className }: {
  branches: { id: string; name: string }[]; value: string; onChange: (id: string) => void; label?: string; disabled?: boolean; loading?: boolean; error?: string | null; id?: string; className?: string;
}) {
  return (
    <div className={className ?? "fg"} style={{ marginBottom: 16 }}>
      <label className="field-label" htmlFor={id}>{label}</label>
      <select id={id} className="field" value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled || loading} aria-invalid={error ? true : undefined} data-testid="paid-by-branch">
        <option value="">{loading ? "Loading branches…" : COMPANY_CASH_OPTION_LABEL}</option>
        {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        {value && !loading && !branches.some((b) => b.id === value) && <option value={value}>Selected branch</option>}
      </select>
      {error && <div className="t-sub" style={{ marginTop: 6, color: "var(--danger, #b42318)" }} role="alert">{error}</div>}
      {value && <div className="t-sub" style={{ marginTop: 6 }} data-testid="branch-attribution-note">{BRANCH_MONEY_NOTE}</div>}
    </div>
  );
}
