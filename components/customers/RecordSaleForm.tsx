"use client";
import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createCustomerSale, updateCustomerSale, getCurrentExchangeRateForForm, getCentralStockAvailabilityAction } from "@/app/actions";
import { centralStockLinesIssue } from "@/lib/centralStockLineCheck";
import { fmt, todayInZone, fmtDate } from "@/lib/format";
import { applyCurrencySettlementDirection, computeCustomerSaleEffect } from "@/lib/currencySettlementMath";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import type { ProductOption } from "@/components/shared/ProductQuickEntry";
import SaleProductLines, { type SaleLine, EMPTY_SALE_LINE, parseLineNum, saleLineTotal } from "./SaleProductLines";
import DateFieldError from "@/components/shared/DateFieldError";
import FormWorkspace from "@/components/shared/FormWorkspace";

type Customer = { id: string; name: string; balanceCdf: number; balanceUsd: number; openingCdf?: number; openingUsd?: number };
type Sale = {
  id: string; version: number; customerId: string; date: string; referenceNumber: string; currency: string;
  amountCdf: number; amountUsd: number; exchangeRate: number | null; notes: string;
  // Whether this sale's units are already deducted from Central Stock (CustomerSale.stockAccounted).
  // A historical sale saved before stock accounting (false) is edited as a financial record only.
  stockAccounted?: boolean;
  branchId?: string | null; // the branch the sale is saved under (null / absent = company-wide, a historical or all-branches sale)
  lines: { productId: string | null; productName: string; quantity: number; unit: string; unitPrice: number }[];
};

const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// New Sale form — full dual-currency redesign (2026-09-13): mirrors ReceiveCustomerPaymentForm's
// own "always-visible Amount CDF + Amount USD + Rate" shape exactly, plus RecordPurchaseForm's
// own "product lines drive the amount" auto-sync — a sale is no longer a single totalAmount in
// one currency, it's a genuine dual amount like a Payment (see CustomerSale's own schema comment
// for the full reasoning). `lineCurrency` is ONLY which currency the product table's own Unit
// Price/Total are denominated in (a small pill choice, never a "Currency: CDF ▼" dropdown that
// hides the other Sale Amount field — both CDF/USD Sale Amount inputs stay visible always) — it
// drives which of the two Sale Amount fields auto-syncs from the running product total; the OTHER
// field stays a normal, independently-editable amount, exactly like a Payment's own second
// currency. The Customer Outstanding / Balance After Sale sections reuse the exact same
// applyCurrencySettlementDirection the server uses (never re-derived), and when EDITING an
// existing (always-live, never-pending) sale, the preview first adds back that sale's OWN current
// effect before applying the newly-typed one, so it can never double-count.
export default function RecordSaleForm({ customers, sale, products = [], canCreateProduct = false, tz, branches = [], allBranches = true }: {
  customers: Customer[]; sale?: Sale; products?: ProductOption[]; canCreateProduct?: boolean; tz: string;
  // The branches this user may assign a sale to, and whether they hold company-wide access. A branch-restricted user MUST choose one of `branches`; an all-branches user may also choose none (company-wide).
  branches?: { id: string; name: string }[]; allBranches?: boolean;
}) {
  const router = useRouter();
  const editing = !!sale;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [customerId, setCustomerId] = useState(sale?.customerId ?? customers[0]?.id ?? "");
  const [date, setDate] = useState(sale?.date ?? todayInZone(tz));
  const [referenceNumber, setReferenceNumber] = useState(sale?.referenceNumber ?? "");
  const [branchId, setBranchId] = useState(sale ? (sale.branchId ?? "") : !allBranches && branches.length === 1 ? branches[0].id : "");
  const [lineCurrency, setLineCurrency] = useState<"CDF" | "USD">((sale?.currency as "CDF" | "USD") ?? "CDF");
  const [amountCdf, setAmountCdf] = useState(sale ? String(sale.amountCdf) : "");
  const [amountUsd, setAmountUsd] = useState(sale ? String(sale.amountUsd) : "");
  const [exchangeRate, setExchangeRate] = useState(sale?.exchangeRate ? String(sale.exchangeRate) : "");
  const [notes, setNotes] = useState(sale?.notes ?? "");
  const [lines, setLines] = useState<SaleLine[]>(
    sale?.lines.length
      ? sale.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: String(l.quantity), unit: l.unit, unitPrice: String(l.unitPrice) }))
      : [{ ...EMPTY_SALE_LINE }]
  );
  const [productList, setProductList] = useState<ProductOption[]>(products);
  // CENTRAL STOCK AVAILABILITY (2026-10-07): a sale takes goods out of Central Stock, so the form
  // fetches the canonical per-product figure when it opens and shows "Available: N" / the exact
  // shortfall under each product — the same mirror Branch Goods Dispatch uses. When EDITING a
  // stock-accounted sale, its own current quantities are already deducted from that figure, so
  // they are added back here (the server releases them the same way before its own check) —
  // never for a historical sale that was never deducted. Courtesy only; the server is the rule.
  const stockGated = !editing || sale.stockAccounted === true;
  const [central, setCentral] = useState<Record<string, number> | null>(null);
  useEffect(() => {
    if (!open || !stockGated) return;
    let cancelled = false;
    getCentralStockAvailabilityAction().then((m) => {
      if (cancelled) return;
      const own: Record<string, number> = { ...m };
      if (editing) for (const l of sale.lines) if (l.productId && l.quantity > 0) own[l.productId] = (own[l.productId] ?? 0) + l.quantity;
      setCentral(own);
    }).catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const stockLines = lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: parseLineNum(l.quantity) }));
  const stockIssue = stockGated ? centralStockLinesIssue(stockLines, central) : null;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    getCurrentExchangeRateForForm()
      .then((r) => { if (!cancelled && !exchangeRate && r.currentRate) setExchangeRate(String(r.currentRate)); })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // §11: "the product lines determine/validate the sale total" — the LINE-priced currency's own
  // Sale Amount field always auto-syncs from the running product total (never independently
  // typed for that side); the other currency's field is left exactly as the user set it.
  function updateLines(next: SaleLine[]) {
    setLines(next);
    setError(null);
    const total = saleLineTotal(next);
    if (lineCurrency === "CDF") setAmountCdf(String(total)); else setAmountUsd(String(total));
  }

  // Switching which currency the products are priced in re-syncs the total onto the NEW field
  // and clears the old one (it no longer represents these lines).
  function changeLineCurrency(next: "CDF" | "USD") {
    if (next === lineCurrency) return;
    setLineCurrency(next);
    const total = saleLineTotal(lines);
    if (next === "CDF") { setAmountCdf(String(total)); setAmountUsd("0"); } else { setAmountUsd(String(total)); setAmountCdf("0"); }
  }

  const selectedCustomer = useMemo(() => customers.find((c) => c.id === customerId), [customers, customerId]);
  const cdfVal = parseNum(amountCdf), usdVal = parseNum(amountUsd), rateVal = parseNum(exchangeRate);
  const applied = applyCurrencySettlementDirection(cdfVal, usdVal, "both", rateVal || null);
  // Editing an existing (always-live) sale: first add back ITS OWN current effect so the preview
  // reflects "balance excluding this sale," never double-counting the old amount underneath the
  // newly-typed one.
  const oldApplied = editing ? applyCurrencySettlementDirection(sale.amountCdf, sale.amountUsd, "both", sale.exchangeRate) : { cdf: 0, usd: 0 };
  // "Balance excluding this sale" = the current balance with this sale's own effect taken back
  // out — computeCustomerSaleEffect of the NEGATED old amounts, so the sign is never re-typed here.
  const excluded = selectedCustomer ? computeCustomerSaleEffect(selectedCustomer.balanceCdf, selectedCustomer.balanceUsd, { cdf: -oldApplied.cdf, usd: -oldApplied.usd }) : null;
  const beforeCdf = excluded ? excluded.afterCdf : null;
  const beforeUsd = excluded ? excluded.afterUsd : null;
  // A Sale INCREASES what the customer owes (positive = owes Faraj): 0 + 120 = +120. Same helper
  // and sign as foldCustomerBalance — never invented here.
  const effect = beforeCdf !== null && beforeUsd !== null ? computeCustomerSaleEffect(beforeCdf, beforeUsd, applied) : null;
  const afterCdf = effect ? effect.afterCdf : null;
  const afterUsd = effect ? effect.afterUsd : null;

  function validateLines(): string | null {
    for (const l of lines) {
      const hasName = l.productName.trim().length > 0;
      const hasQtyText = l.quantity.trim().length > 0;
      if (!hasName && !hasQtyText) continue;
      if (!hasName) return "Enter a product for every line item.";
      if (!hasQtyText || parseLineNum(l.quantity) <= 0) return "Quantity must be greater than 0 for every line item.";
    }
    if (!lines.some((l) => l.productName.trim() && parseLineNum(l.quantity) > 0)) return "Add at least one product line.";
    // Central Stock availability — the same rule the server enforces (checkCentralStockAvailability).
    return stockIssue;
  }

  function reset() {
    setCustomerId(customers[0]?.id ?? ""); setDate(todayInZone(tz)); setReferenceNumber(""); setBranchId(!allBranches && branches.length === 1 ? branches[0].id : ""); setLineCurrency("CDF");
    setAmountCdf(""); setAmountUsd(""); setExchangeRate(""); setNotes("");
    setLines([{ ...EMPTY_SALE_LINE }]);
  }

  async function save() {
    setError(null);
    if (!customerId) { setError("Customer is required."); return; }
    if (!allBranches && !branchId) { setError("Select the branch this sale belongs to."); return; }
    const lineError = validateLines();
    if (lineError) { setError(lineError); return; }
    if (cdfVal <= 0 && usdVal <= 0) { setError("Enter a CDF amount, a USD amount, or both — at least one must be greater than zero."); return; }

    setSaving(true);
    try {
      const input = {
        customerId, date, referenceNumber, currency: lineCurrency, notes, branchId: branchId || null,
        exchangeRate: rateVal > 0 ? rateVal : undefined,
        amountCdf: cdfVal, amountUsd: usdVal,
        lines: lines.filter((l) => l.productName.trim() && parseLineNum(l.quantity) > 0).map((l) => ({ productId: l.productId || undefined, productName: l.productName.trim(), quantity: parseLineNum(l.quantity), unit: l.unit || undefined, unitPrice: parseLineNum(l.unitPrice) })),
      };
      const res = editing ? await updateCustomerSale({ id: sale.id, version: sale.version, ...input }) : await createCustomerSale(input);
      if (!res.ok) { setError(res.error ?? "Could not save sale."); return; }

      setOpen(false);
      if (!editing) reset();
      toast(editing ? "Sale updated" : "Sale recorded", referenceNumber || undefined);
      router.refresh();
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      setError("Something went wrong. Please try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      {editing ? (
        <button type="button" className="icon-btn" title="Edit sale" aria-label="Edit sale" onClick={() => setOpen(true)}><Icon name="edit" size={15} /></button>
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />New Sale</button>
      )}
      {open && (
        <FormWorkspace
          icon="finance"
          title={editing ? "Edit Sale" : "New Sale"}
          meta={<><Icon name="history" size={18} /><div><b>Business Date: {fmtDate(date)}</b><span>{tz}</span></div></>}
          onClose={() => setOpen(false)}
          bodyClassName="txf"
          footer={<><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving || (cdfVal <= 0 && usdVal <= 0) || !!stockIssue} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Record Sale"}</button></>}
        >
          <section className="txf-section">
            <div className="txf-section-head"><h4>Customer &amp; Date</h4></div>
            <div className="field-row txf-grid">
              <div className="fg"><label className="field-label">Customer</label>
                <select className="field" value={customerId} onChange={(e) => setCustomerId(e.target.value)}>
                  {customers.length === 0 && <option value="">No customers yet</option>}
                  {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <div className="fg"><label className="field-label" htmlFor="sale-branch">Branch{allBranches ? " (optional)" : ""}</label>
                <select id="sale-branch" className="field" value={branchId} onChange={(e) => setBranchId(e.target.value)} disabled={editing && !allBranches} title={editing && !allBranches ? "A sale cannot be moved to another branch" : undefined}>
                  {allBranches ? <option value="">Company-wide (no branch)</option> : <option value="">Select a branch…</option>}
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </div>
              <div className="fg"><label className="field-label">Sale date</label>
                <input type="date" className="field num" value={date} max={todayInZone(tz)} onChange={(e) => setDate(e.target.value)} /><DateFieldError error={error} /></div>
              <div className="fg"><label className="field-label">Invoice / Reference</label><input className="field" value={referenceNumber} onChange={(e) => setReferenceNumber(e.target.value)} placeholder="Optional" /></div>
            </div>
          </section>

          {/* CUSTOMER OUTSTANDING — always the canonical live balance, never a UI-only figure. */}
          {selectedCustomer && (
            <section className="txf-section">
              <div className="txf-section-head"><h4>Customer Outstanding</h4></div>
              <div className="txf-stats">
                <div className="txf-stat"><span>USD</span><b className="num">${fmt(beforeUsd ?? 0, 2)}</b>{!!selectedCustomer.openingUsd && <small>Opening balance: ${fmt(selectedCustomer.openingUsd ?? 0)}</small>}</div>
                <div className="txf-stat"><span>CDF</span><b className="num">{fmt(beforeCdf ?? 0)} FC</b>{!!selectedCustomer.openingCdf && <small>Opening balance: {fmt(selectedCustomer.openingCdf ?? 0)} FC</small>}</div>
              </div>
            </section>
          )}

          <SaleProductLines
            lines={lines}
            onChange={updateLines}
            products={productList}
            onProductCreated={(p) => setProductList((prev) => [...prev, p])}
            canCreateProduct={canCreateProduct}
            currency={lineCurrency}
            onCurrencyChange={changeLineCurrency}
            exchangeRate={rateVal || null}
            centralStock={stockGated ? central : undefined}
            onCurrencySuggested={editing ? undefined : (next, nextLines) => {
              setLines(nextLines); setError(null); setLineCurrency(next);
              const total = saleLineTotal(nextLines);
              if (next === "CDF") { setAmountCdf(String(total)); setAmountUsd("0"); } else { setAmountUsd(String(total)); setAmountCdf("0"); }
            }}
          />

          {/* SALE AMOUNT — both currencies always visible, never a toggle that hides one
              (§1). The line-priced side auto-syncs from the products above; the other side
              is a genuinely independent amount, same as a Payment's own dual amounts. */}
          <section className="txf-section">
            <div className="txf-section-head"><h4>Sale Amount</h4></div>
            <div className="txf-help">Auto-filled from the products above; add the other currency only if the sale carries both</div>
            <div className="field-row txf-grid">
              <div className="fg"><label className="field-label">Amount CDF</label>
                <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={amountCdf} onChange={(e) => setAmountCdf(e.target.value)} placeholder="0" /></div></div>
              <div className="fg"><label className="field-label">Amount USD</label>
                <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={amountUsd} onChange={(e) => setAmountUsd(e.target.value)} placeholder="0" /></div></div>
              <div className="fg"><label className="field-label">Exchange Rate (FC per $1)</label>
                <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" value={exchangeRate} onChange={(e) => setExchangeRate(e.target.value)} placeholder="e.g. 2900" /></div></div>
            </div>
            {/* BALANCE AFTER SALE — live, client-side, via the SAME canonical
                applyCurrencySettlementDirection the server uses; never saved just to preview. */}
            {selectedCustomer && (
              <div className="review-block">
                <div className="review-line"><span className="rl">Balance After Sale (USD)</span><span className="rv num" style={{ fontWeight: 700 }}>${fmt(afterUsd ?? 0, 2)}</span></div>
                <div className="review-line"><span className="rl">Balance After Sale (CDF)</span><span className="rv num" style={{ fontWeight: 700 }}>{fmt(afterCdf ?? 0)}</span></div>
              </div>
            )}
          </section>

          <section className="txf-section">
            <div className="txf-section-head"><h4>Notes</h4></div>
            <textarea className="field" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional" />
          </section>
          {error && <p className="txf-error">{error}</p>}
        </FormWorkspace>
      )}
    </>
  );
}
