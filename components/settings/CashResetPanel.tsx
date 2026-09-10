"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { resetFinancialData, type CashResetScope } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

const CONFIRM_PHRASE = "RESET FINANCIAL DATA";

export default function CashResetPanel({ preview }: { preview: { reports: number; expenses: number; payments: number; purchases: number; openingBalance: number; conversions: number; products: number } }) {
  const router = useRouter();
  const [wantReports, setWantReports] = useState(false);
  const [wantExpenses, setWantExpenses] = useState(false);
  const [wantPayments, setWantPayments] = useState(false);
  const [wantPurchases, setWantPurchases] = useState(false);
  const [wantOpeningBalance, setWantOpeningBalance] = useState(false);
  const [wantConversions, setWantConversions] = useState(false);
  const [wantProducts, setWantProducts] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [password, setPassword] = useState("");
  const [reason, setReason] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  // Every Expense belongs to exactly one Daily Report (required FK, cascading delete) —
  // selecting Daily Reports always wipes Expenses too, so that checkbox is shown as
  // included-and-locked rather than letting the admin believe it's independent.
  const expensesLocked = wantReports;
  const expensesEffective = wantExpenses || wantReports;

  function toggleFactoryReset(on: boolean) {
    setWantReports(on); setWantExpenses(on); setWantPayments(on); setWantPurchases(on); setWantOpeningBalance(on); setWantConversions(on); setWantProducts(on);
  }

  const allSelected = wantReports && wantPayments && wantPurchases && wantOpeningBalance && wantConversions && wantProducts;

  const scopes: CashResetScope[] = [
    ...(wantReports ? (["reports"] as const) : []),
    ...(expensesEffective ? (["expenses"] as const) : []),
    ...(wantPayments ? (["payments"] as const) : []),
    ...(wantPurchases ? (["purchases"] as const) : []),
    ...(wantOpeningBalance ? (["openingBalance"] as const) : []),
    ...(wantConversions ? (["conversions"] as const) : []),
    ...(wantProducts ? (["products"] as const) : []),
  ];
  const anySelected = scopes.length > 0;

  // Opening Cash Balance is handled separately from the others below — it's the one scope
  // that zeroes an amount on an existing record rather than deleting rows outright.
  const deletedAffected = {
    reports: wantReports ? preview.reports : 0,
    expenses: expensesEffective ? preview.expenses : 0,
    payments: wantPayments ? preview.payments : 0,
    purchases: wantPurchases ? preview.purchases : 0,
    conversions: wantConversions ? preview.conversions : 0,
    products: wantProducts ? preview.products : 0,
  };
  const totalDeletedAffected = deletedAffected.reports + deletedAffected.expenses + deletedAffected.payments + deletedAffected.purchases + deletedAffected.conversions + deletedAffected.products;
  const totalAffected = totalDeletedAffected + (wantOpeningBalance ? 1 : 0);

  const canContinue = anySelected && phrase === CONFIRM_PHRASE && password.length > 0;

  function reset() {
    setWantReports(false); setWantExpenses(false); setWantPayments(false); setWantPurchases(false); setWantOpeningBalance(false); setWantConversions(false); setWantProducts(false);
    setPhrase(""); setPassword(""); setReason(""); setConfirming(false); setError(null);
  }

  async function execute() {
    setSubmitting(true); setError(null);
    try {
      const res = await resetFinancialData({ scopes, confirmPhrase: phrase, password, reason: reason || undefined });
      if (!res.ok) { setError(res.error); return; }
      setConfirming(false);
      setResult(
        `Deleted ${res.deletedReports} daily report(s), ${res.deletedExpenses} expense(s), ${res.deletedPayments} supplier payment(s), ` +
        `${res.deletedPurchases} supplier purchase(s), ${res.deletedConversions} currency conversion(s), ${res.deletedProducts} product(s).` +
        (wantOpeningBalance ? ` Opening Cash Balance amount zeroed (record kept).` : "")
      );
      toast("Financial data reset", `${res.totalDeleted} item(s) affected`);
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
    <div style={{ border: "1px solid var(--crit)", borderRadius: 12, padding: 18, background: "var(--crit-soft)" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
        <Icon name="alert" size={18} stroke={2} style={{ color: "var(--crit)" }} />
        <h4 style={{ margin: 0, color: "var(--crit)" }}>Danger Zone — Financial Data Reset</h4>
      </div>
      <p style={{ fontSize: 12.5, color: "var(--muted)", margin: "4px 0 14px" }}>
        Available Cash, Overall Cash Collected, Today&apos;s Cash Collected, and the Cash Ledger are always
        computed live from Daily Reports, Expenses, Supplier Payments, the Opening Cash Balance, and Currency
        Conversions — there is nothing to reset except these underlying records. Selecting those five brings
        Available Cash to exactly zero. Supplier Purchases (invoice/goods-received history) don&apos;t feed into
        Available Cash themselves — only Payments do — but can be cleared here too, alongside Payments, to reset
        Supplier Outstanding Balance history. Products are catalog data, not cash history, but can also be wiped
        here — doing so deletes every product along with its inventory receipt and distribution history.{" "}
        <b>Deletions are permanent and cannot be undone.</b>
      </p>

      <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 14 }}>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={wantReports} onChange={(e) => setWantReports(e.target.checked)} />
          Daily Reports — cash collected ({preview.reports} record{preview.reports === 1 ? "" : "s"})
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, opacity: expensesLocked ? 0.7 : 1 }}>
          <input type="checkbox" checked={expensesEffective} disabled={expensesLocked} onChange={(e) => setWantExpenses(e.target.checked)} />
          Expenses ({preview.expenses} record{preview.expenses === 1 ? "" : "s"}){expensesLocked ? " — included automatically, expenses belong to a report" : ""}
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={wantPayments} onChange={(e) => setWantPayments(e.target.checked)} />
          Supplier Payments ({preview.payments} record{preview.payments === 1 ? "" : "s"})
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={wantPurchases} onChange={(e) => setWantPurchases(e.target.checked)} />
          Supplier Purchases — invoice/goods-received history ({preview.purchases} record{preview.purchases === 1 ? "" : "s"})
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={wantOpeningBalance} onChange={(e) => setWantOpeningBalance(e.target.checked)} />
          Opening Cash Balance — zero the amount only{preview.openingBalance ? "" : " (nothing set)"}
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13 }}>
          <input type="checkbox" checked={wantConversions} onChange={(e) => setWantConversions(e.target.checked)} />
          Currency Conversions ({preview.conversions} record{preview.conversions === 1 ? "" : "s"})
        </label>
        <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 13, color: "var(--crit)" }}>
          <input type="checkbox" checked={wantProducts} onChange={(e) => setWantProducts(e.target.checked)} />
          Products — entire catalog, plus their inventory receipt/distribution history ({preview.products} product{preview.products === 1 ? "" : "s"})
        </label>
        <button
          type="button" className="btn" style={{ alignSelf: "flex-start", marginTop: 4 }}
          onClick={() => toggleFactoryReset(!allSelected)}
        >
          {allSelected ? "Unselect all" : "Factory Reset — select all"}
        </button>
      </div>

      {anySelected && (
        <div style={{ borderTop: "1px solid var(--border)", paddingTop: 14 }}>
          <p style={{ fontSize: 13, fontWeight: 600, margin: "0 0 10px" }}>
            {totalDeletedAffected > 0 && (
              <>
                This will permanently delete {totalDeletedAffected} record{totalDeletedAffected === 1 ? "" : "s"}:{" "}
                {[
                  deletedAffected.reports > 0 && `${deletedAffected.reports} daily report(s)`,
                  deletedAffected.expenses > 0 && `${deletedAffected.expenses} expense(s)`,
                  deletedAffected.payments > 0 && `${deletedAffected.payments} supplier payment(s)`,
                  deletedAffected.purchases > 0 && `${deletedAffected.purchases} supplier purchase(s)`,
                  deletedAffected.conversions > 0 && `${deletedAffected.conversions} currency conversion(s)`,
                  deletedAffected.products > 0 && `${deletedAffected.products} product(s)`,
                ].filter(Boolean).join(", ")}.{" "}
              </>
            )}
            {wantOpeningBalance && "The Opening Cash Balance amount will be reset to zero — the record itself (effective date, notes, history) is kept. "}
            {wantReports && "The next Daily Report submitted afterwards will start calculating from zero, as if this were a brand-new installation. "}
            {wantProducts && "Every product's inventory receipt and distribution history will be deleted along with it — the Products and Inventory pages will start empty."}
          </p>

          <div style={{ display: "flex", flexDirection: "column", gap: 8, maxWidth: 340 }}>
            <label className="field-label">Type <code>{CONFIRM_PHRASE}</code> to confirm</label>
            <input className="field" value={phrase} onChange={(e) => setPhrase(e.target.value)} placeholder={CONFIRM_PHRASE} />
            <label className="field-label" htmlFor="cash-reset-password">Re-enter your password</label>
            <input id="cash-reset-password" name="cash-reset-confirm-password" className="field" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
            <label className="field-label">Reason (optional)</label>
            <textarea className="field" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this reset being performed?" />
            {error && <p style={{ color: "var(--crit)", fontSize: 12.5, margin: 0 }}>{error}</p>}
            <button className="btn" style={{ background: "var(--crit)", color: "#fff", borderColor: "var(--crit)" }} disabled={!canContinue} onClick={() => setConfirming(true)}>
              <Icon name="alert" className="ico" size={15} />Continue to final confirmation
            </button>
          </div>
        </div>
      )}

      {result && <p style={{ fontSize: 12.5, color: "var(--good)", marginTop: 12 }}>{result}</p>}

      {confirming && (
        <div className="overlay">
          <div className="modal" style={{ maxWidth: 440 }}>
            <div className="modal-head"><Icon name="alert" size={20} stroke={2} style={{ color: "var(--crit)" }} /><h3>Are you absolutely sure?</h3></div>
            <div className="modal-body">
              <p style={{ fontSize: 13.5 }}>
                {totalDeletedAffected > 0 && <>You are about to <b>permanently delete {totalDeletedAffected} record{totalDeletedAffected === 1 ? "" : "s"}</b>. </>}
                {wantOpeningBalance && <>The <b>Opening Cash Balance amount will be reset to zero</b>. </>}
                {wantProducts && <>This includes <b>every product&apos;s inventory receipt and distribution history</b>. </>}
                This cannot be undone — there is no backup or recovery built into this action.
              </p>
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setConfirming(false)} disabled={submitting}>Cancel</button>
              <div className="spacer" />
              <button className="btn" style={{ background: "var(--crit)", color: "#fff", borderColor: "var(--crit)" }} onClick={execute} disabled={submitting}>
                {submitting ? "Working…" : `Confirm — affects ${totalAffected} item${totalAffected === 1 ? "" : "s"}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
