"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { resetSystemData, type SystemResetPreview } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const CONFIRM_PHRASE = "DELETE ALL DATA";

// The "factory reset" counterpart to CashResetPanel's scoped Financial Data Reset — one action
// that wipes every operational table at once (see resetSystemData's own comment in
// app/actions.ts for the exact preserved/wiped list), rather than per-category checkboxes.
// Deliberately its own panel, not folded into CashResetPanel, so the two stay visually and
// functionally distinct: "reset some financial history" vs. "reset the entire system back to a
// blank installation".
export default function SystemResetPanel({ preview }: { preview: SystemResetPreview }) {
  const router = useRouter();
  const [includeAuditLog, setIncludeAuditLog] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [password, setPassword] = useState("");
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  const totalAffected = preview.total + (includeAuditLog ? preview.auditLogs : 0);
  const canContinue = phrase === CONFIRM_PHRASE && password.length > 0 && acknowledged;

  function reset() {
    setIncludeAuditLog(false); setAcknowledged(false); setPhrase(""); setPassword(""); setReason(""); setConfirming(false); setError(null);
  }

  async function execute() {
    setSubmitting(true); setError(null);
    try {
      const res = await resetSystemData({ confirmPhrase: phrase, password, includeAuditLog, reason: reason || undefined });
      if (!res.ok) { setError(res.error); return; }
      setConfirming(false);
      setResult(`Reset complete — ${res.preview.total + (includeAuditLog ? res.preview.auditLogs : 0)} record(s) affected. Faraj OS is now back to a blank operational state.`);
      toast("System reset complete", "All operational data has been cleared");
      reset();
      router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div style={{ border: "1px solid var(--crit)", borderRadius: 12, padding: 18, background: "var(--crit-soft)", marginTop: 16 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
        <Icon name="alert" size={18} stroke={2} style={{ color: "var(--crit)" }} />
        <h4 style={{ margin: 0, color: "var(--crit)" }}>Danger Zone — Complete System Reset</h4>
      </div>
      <p style={{ fontSize: 12.5, color: "var(--muted)", margin: "4px 0 14px" }}>
        Permanently deletes every Daily Report, Stock Receipt, Stock Movement, Inventory Valuation, Distribution,
        Goods Received, Supplier Purchase, Supplier Payment, Supplier Goods Settlement, Declaration, Company Expense,
        Monthly Branch Profit record, Currency Conversion, Currency Settlement, Branch Goods Dispatch, Branch Payment,
        Task, Goal, Generated Report, Saved Statement, Notification and AI feedback entry, and zeroes every Opening
        Cash Balance, Branch Opening Balance, Branch Goods Opening Balance and Supplier Opening Balance (the records
        themselves are kept, only the amounts clear). Branches, Products, Categories, Suppliers, Expense Categories,
        Users, Roles and Permissions are <b>not</b> touched — Faraj OS stays fully configured and immediately usable
        afterward, just with no operational history. <b>This cannot be undone.</b>
      </p>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit,minmax(170px,1fr))", gap: "4px 16px", fontSize: 12.5, color: "var(--text-2)", marginBottom: 14, padding: "10px 12px", background: "var(--surface)", borderRadius: 10 }}>
        <div>Daily Reports: <b>{preview.dailyReports}</b></div>
        <div>Expenses: <b>{preview.expenses}</b></div>
        <div>Stock Receipts: <b>{preview.stockReceipts}</b></div>
        <div>Stock Movements: <b>{preview.stockMovements}</b></div>
        <div>Inventory Valuations: <b>{preview.inventoryValuations}</b></div>
        <div>Distributions: <b>{preview.distributions}</b></div>
        <div>Goods Received: <b>{preview.goodsReceipts}</b></div>
        <div>Supplier Purchases: <b>{preview.supplierPurchases}</b></div>
        <div>Supplier Payments: <b>{preview.supplierPayments}</b></div>
        <div>Supplier Goods Settlements: <b>{preview.supplierGoodsSettlements}</b></div>
        <div>Declarations: <b>{preview.declarations}</b></div>
        <div>Company Expenses: <b>{preview.companyExpenses}</b></div>
        <div>Monthly Profit records: <b>{preview.monthlyBranchProfits}</b></div>
        <div>Currency Conversions: <b>{preview.currencyConversions}</b></div>
        <div>Currency Settlements: <b>{preview.currencySettlements}</b></div>
        <div>Branch Goods Dispatches: <b>{preview.branchGoodsDispatches}</b></div>
        <div>Branch Payments: <b>{preview.branchPayments}</b></div>
        <div>Tasks: <b>{preview.tasks}</b></div>
        <div>Goals: <b>{preview.goals}</b></div>
        <div>AI Feedback entries: <b>{preview.aiFeedback}</b></div>
        <div>Generated Reports: <b>{preview.generatedReports}</b></div>
        <div>Saved Statements: <b>{preview.savedStatements}</b></div>
        <div>Notifications: <b>{preview.notifications}</b></div>
        <div>Branch Opening Balances set: <b>{preview.branchOpeningBalancesSet}</b></div>
        <div>Branch Goods Opening Balances set: <b>{preview.branchGoodsOpeningBalancesSet}</b></div>
        <div>Opening Cash Balance set: <b>{preview.openingCashBalanceSet}</b></div>
        <div>Supplier Opening Balances set: <b>{preview.supplierOpeningBalancesSet}</b></div>
      </div>

      <label style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 13, marginBottom: 8 }}>
        <input type="checkbox" checked={includeAuditLog} onChange={(e) => setIncludeAuditLog(e.target.checked)} style={{ marginTop: 2 }} />
        <span>Also clear the Audit Log ({preview.auditLogs} entrie{preview.auditLogs === 1 ? "" : "s"}) — <b>not recommended</b>, this removes the accountability trail of everything that happened before this reset, including who performed it.</span>
      </label>

      <label style={{ display: "flex", alignItems: "flex-start", gap: 8, fontSize: 13, marginBottom: 14 }}>
        <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} style={{ marginTop: 2 }} />
        <span>I understand that this action permanently deletes business data and cannot be undone.</span>
      </label>

      <div style={{ borderTop: "1px solid var(--border)", paddingTop: 14 }}>
        <p style={{ fontSize: 13, fontWeight: 600, margin: "0 0 10px" }}>
          This permanently deletes operational data and cannot be undone.
        </p>
        <div style={{ display: "flex", flexDirection: "column", gap: 8, maxWidth: 340 }}>
          <label className="field-label">Type <code>{CONFIRM_PHRASE}</code> to confirm</label>
          <input className="field" value={phrase} onChange={(e) => setPhrase(e.target.value)} placeholder={CONFIRM_PHRASE} />
          <label className="field-label" htmlFor="system-reset-password">Re-enter your password</label>
          <input id="system-reset-password" name="system-reset-confirm-password" className="field" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          <label className="field-label">Reason (optional)</label>
          <textarea className="field" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this reset being performed?" />
          {error && <p style={{ color: "var(--crit)", fontSize: 12.5, margin: 0 }}>{error}</p>}
          <button className="btn" style={{ background: "var(--crit)", color: "#fff", borderColor: "var(--crit)" }} disabled={!canContinue} onClick={() => setConfirming(true)}>
            <Icon name="alert" className="ico" size={15} />Reset all system data
          </button>
        </div>
      </div>

      {result && <p style={{ fontSize: 12.5, color: "var(--good)", marginTop: 12 }}>{result}</p>}

      {confirming && (
        <div className="overlay">
          <div className="modal" style={{ maxWidth: 440 }}>
            <div className="modal-head"><Icon name="alert" size={20} stroke={2} style={{ color: "var(--crit)" }} /><h3>Are you absolutely sure?</h3></div>
            <div className="modal-body">
              <p style={{ fontSize: 13.5 }}>
                You are about to <b>permanently delete {totalAffected} record{totalAffected === 1 ? "" : "s"}</b> across
                every operational module in Faraj OS{includeAuditLog ? ", including the Audit Log" : ""}.
                This cannot be undone — there is no backup or recovery built into this action.
              </p>
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setConfirming(false)} disabled={submitting}>Cancel</button>
              <div className="spacer" />
              <button className="btn" style={{ background: "var(--crit)", color: "#fff", borderColor: "var(--crit)" }} onClick={execute} disabled={submitting}>
                {submitting ? "Working…" : `Confirm — delete ${totalAffected} item${totalAffected === 1 ? "" : "s"}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
