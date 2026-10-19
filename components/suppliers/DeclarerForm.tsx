"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createDeclarer, updateDeclarer, getDeclarerOpeningStockAction } from "@/app/actions";
import { fmt } from "@/lib/format";
import { calculateLineTotal } from "@/lib/calc";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import ProductQuickEntry, { type ProductOption } from "@/components/shared/ProductQuickEntry";

const EMPTY = { name: "", company: "", contactPerson: "", phone: "", status: "Active", notes: "", openingBalanceCdf: "", openingBalanceUsd: "", openingBalanceEffectiveDate: "", openingBalanceNote: "" };
type Declarer = {
  id: string; name: string; company: string; contactPerson: string; phone: string; status: string; notes: string;
  openingCdf?: number; openingUsd?: number; openingEffectiveDate?: string | null; openingNote?: string;
};

// One product row of the Opening Goods Balance section below — deliberately its own local shape
// (not DeclarerOpeningStockLineInput directly), since the UI needs a display productName and
// string-typed inputs the same way every other line-editor form in this app works.
type StockLine = { productId: string | null; productName: string; quantity: string; unitCost: string };
const EMPTY_STOCK_LINE: StockLine = { productId: null, productName: "", quantity: "", unitCost: "" };

// A declarer's balance carried forward as of a date can legitimately be negative (Faraj owes the
// declarer — see AddSupplierForm's own parseNum for the identical reasoning on the Supplier side).
function parseNum(s: string): number {
  const str = String(s).trim();
  const negative = str.startsWith("-");
  const digits = str.replace(/[^0-9.]/g, "");
  const n = Number(digits) || 0;
  return negative ? -n : n;
}
const parseQty = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;

// Create/edit for a Declarer (customs/import declaration agent) — mirrors AddSupplierForm's own
// opening-balance section (§12 of the 2026-09-12 spec), now covering both create AND edit in one
// form (Supplier splits this across two components; Declarer's own create/edit form was already
// unified, so the opening-balance fields join it here rather than forking a second form).
//
// Opening Goods Balance (2026-09-14) is a SEPARATE section below OPENING BALANCE — deliberately
// never merged into it: OPENING BALANCE above is money the declarer owes/is owed (folded into
// foldDeclarerBalance); this is a starting PHYSICAL quantity (folded into getDeclarerStockMap/
// getDeclarerStockRows, lib/declarers.ts), and the two must never be confused (see
// DeclarerOpeningStock's own schema comment). Saved as one full-replace set on every save — the
// same mechanism serves as this feature's Edit (change a line's quantity in place) AND Delete
// (remove a line from the list before saving) — see saveDeclarerOpeningStock in app/actions.ts.
export default function DeclarerForm({ declarer, products, canCreateProduct, trigger }: {
  declarer?: Declarer; products: ProductOption[]; canCreateProduct: boolean; trigger?: React.ReactNode;
}) {
  const router = useRouter();
  const editing = !!declarer;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [f, setF] = useState(declarer ? {
    name: declarer.name, company: declarer.company, contactPerson: declarer.contactPerson, phone: declarer.phone, status: declarer.status, notes: declarer.notes,
    openingBalanceCdf: declarer.openingCdf ? String(declarer.openingCdf) : "", openingBalanceUsd: declarer.openingUsd ? String(declarer.openingUsd) : "",
    openingBalanceEffectiveDate: declarer.openingEffectiveDate ?? "", openingBalanceNote: declarer.openingNote ?? "",
  } : EMPTY);
  const set = (k: keyof typeof EMPTY, v: string) => setF((p) => ({ ...p, [k]: v }));

  const [stockCurrency, setStockCurrency] = useState<"CDF" | "USD">("CDF");
  const [stockDate, setStockDate] = useState("");
  // Optional CDF-per-USD rate recorded WITH the Opening Goods lines (2026-10-19) — one figure for the set,
  // saved on every line (DeclarerOpeningStock.exchangeRate). Only this rate may ever express these lines
  // in the other currency; left empty, they are valued in their own currency only. Never prefilled from
  // today's company rate: it must be the historical figure the opening goods were actually valued at.
  const [stockRate, setStockRate] = useState("");
  const [stockLines, setStockLines] = useState<StockLine[]>([{ ...EMPTY_STOCK_LINE }]);
  const [stockLoaded, setStockLoaded] = useState(!editing);

  // Lazy-loaded on open (never bundled into the declarer list load — see
  // getDeclarerOpeningStockAction's own comment). Guarded by `stockLoaded` so a save that clears
  // this declarer down to zero opening-goods lines doesn't get silently re-populated by a stale
  // fetch if the modal is closed and reopened without a full page refresh in between.
  useEffect(() => {
    if (!open || !editing || stockLoaded) return;
    let cancelled = false;
    getDeclarerOpeningStockAction(declarer.id)
      .then((rows) => {
        if (cancelled) return;
        if (rows.length > 0) {
          setStockCurrency(rows[0].currency as "CDF" | "USD");
          setStockRate(rows[0].exchangeRate != null ? String(rows[0].exchangeRate) : "");
          setStockDate(rows[0].date);
          setStockLines(rows.map((r) => ({ productId: r.productId, productName: r.productName, quantity: String(r.quantity), unitCost: String(r.unitCost) })));
        }
        setStockLoaded(true);
      })
      .catch((err) => { if (isNextRedirectError(err)) throw err; });
    return () => { cancelled = true; };
  }, [open, editing, declarer?.id, stockLoaded]);

  function updateStockLine(i: number, patch: Partial<StockLine>) {
    setStockLines((p) => p.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  }
  function removeStockLine(i: number) {
    setStockLines((p) => p.filter((_, j) => j !== i));
  }

  const validStockLines = stockLines.filter((l) => l.productId && parseQty(l.quantity) > 0);
  const totalOpeningGoodsValue = validStockLines.reduce((a, l) => a + calculateLineTotal(parseQty(l.quantity), parseNum(l.unitCost)), 0);

  function reset() {
    setF(EMPTY);
    setStockCurrency("CDF"); setStockDate(""); setStockRate(""); setStockLines([{ ...EMPTY_STOCK_LINE }]); setStockLoaded(true);
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const input = {
        name: f.name, company: f.company, contactPerson: f.contactPerson, phone: f.phone, status: f.status, notes: f.notes,
        openingBalanceCdf: parseNum(f.openingBalanceCdf), openingBalanceUsd: parseNum(f.openingBalanceUsd),
        openingBalanceEffectiveDate: f.openingBalanceEffectiveDate, openingBalanceNote: f.openingBalanceNote,
        // Only sent once the (possibly async) existing lines have loaded — never a premature
        // empty array that would wipe out real Opening Goods on an edit form that hasn't
        // finished fetching yet (see saveDeclarerOpeningStock's own "undefined leaves it
        // untouched" comment in app/actions.ts).
        openingStockLines: stockLoaded
          ? validStockLines.map((l) => ({ productId: l.productId!, quantity: parseQty(l.quantity), unitCost: parseNum(l.unitCost), currency: stockCurrency, exchangeRate: stockRate.trim() === "" ? null : parseNum(stockRate) }))
          : undefined,
        openingStockDate: stockDate,
      };
      const res = editing ? await updateDeclarer({ id: declarer.id, ...input }) : await createDeclarer(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Declarer updated" : "Declarer added", f.name);
        router.refresh();
      } else setError(res.error ?? "Could not save declarer.");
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
      {trigger ? (
        <span onClick={() => setOpen(true)}>{trigger}</span>
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />Add declarer</button>
      )}
      {open && (
        <div className="overlay overlay-ws" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal modal-ws">
            <div className="modal-head"><Icon name="file" size={20} stroke={2} /><h3>{editing ? "Edit Declarer" : "Add Declarer"}</h3>
              <button type="button" className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Declarer name</label><input className="field" value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="e.g. Prince Trading" autoFocus /></div>
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Company</label><input className="field" value={f.company} onChange={(e) => set("company", e.target.value)} placeholder="Company / agency name" /></div>
                <div className="fg" style={{ maxWidth: 150 }}><label className="field-label">Status</label>
                  <select className="field" value={f.status} onChange={(e) => set("status", e.target.value)}><option>Active</option><option>Inactive</option></select></div>
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Contact person</label><input className="field" value={f.contactPerson} onChange={(e) => set("contactPerson", e.target.value)} /></div>
                <div className="fg"><label className="field-label">Phone</label><input className="field" value={f.phone} onChange={(e) => set("phone", e.target.value)} /></div>
              </div>
              <label className="field-label">Notes</label>
              <textarea className="field" rows={2} value={f.notes} onChange={(e) => set("notes", e.target.value)} />

              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", margin: "16px 0 6px", letterSpacing: ".04em" }}>
                OPENING ACCOUNT BALANCE (optional) — balance carried forward from before this declarer was entered into Faraj OS
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">CDF</label>
                  <div className="cur-input"><span className="pre">FC</span><input className="num" inputMode="numeric" value={f.openingBalanceCdf} onChange={(e) => set("openingBalanceCdf", e.target.value)} placeholder="0" /></div></div>
                <div className="fg"><label className="field-label">USD</label>
                  <div className="cur-input"><span className="pre">$</span><input className="num" inputMode="numeric" value={f.openingBalanceUsd} onChange={(e) => set("openingBalanceUsd", e.target.value)} placeholder="0" /></div></div>
              </div>
              <div className="field-row">
                <div className="fg"><label className="field-label">Effective date</label>
                  <input type="date" className="field num" value={f.openingBalanceEffectiveDate} onChange={(e) => set("openingBalanceEffectiveDate", e.target.value)} /></div>
              </div>
              <label className="field-label">Opening balance note (optional)</label>
              <input className="field" value={f.openingBalanceNote} onChange={(e) => set("openingBalanceNote", e.target.value)} placeholder="e.g. Balance carried forward" />

              <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", margin: "18px 0 6px", letterSpacing: ".04em" }}>
                OPENING GOODS BALANCE (optional) — physical stock the declarer already held before entering Faraj OS
              </div>
              <div className="notice" style={{ background: "var(--surface-2)", borderColor: "var(--border)" }}>
                <Icon name="info" className="ico" size={16} />
                <div>Adds directly to Declarer Stock — never affects the Declarer&apos;s account balance and never creates a Supplier Purchase.</div>
              </div>
              <div className="field-row" style={{ marginTop: 8 }}>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Effective date</label>
                  <input type="date" className="field num" value={stockDate} onChange={(e) => setStockDate(e.target.value)} /></div>
                <div className="fg" style={{ maxWidth: 120 }}><label className="field-label">Currency</label>
                  <select className="field" value={stockCurrency} onChange={(e) => setStockCurrency(e.target.value as "CDF" | "USD")}><option value="CDF">CDF</option><option value="USD">USD</option></select></div>
                <div className="fg" style={{ maxWidth: 170 }}><label className="field-label">Exchange rate (optional)</label>
                  <div className="cur-input"><span className="pre">FC/$</span><input className="num" inputMode="numeric" placeholder="e.g. 2800" value={stockRate} onChange={(e) => setStockRate(e.target.value)} title="The CDF-per-USD rate these opening goods were valued at — lets Declarer Stock show them in the other currency. Leave empty if unknown; it is never guessed." /></div></div>
              </div>

              {!stockLoaded ? (
                <div style={{ fontSize: 12.5, color: "var(--muted)", padding: "8px 0" }}>Loading opening goods…</div>
              ) : (
                <div style={{ marginTop: 4 }}>
                  {stockLines.map((l, i) => {
                    const qty = parseQty(l.quantity);
                    const cost = parseNum(l.unitCost);
                    const value = calculateLineTotal(qty, cost);
                    return (
                      <div key={i} className="card" style={{ padding: 10, marginBottom: 8, background: "var(--surface-2)" }}>
                        <div style={{ display: "grid", gridTemplateColumns: "1fr 90px 110px 30px", gap: 8, alignItems: "center" }}>
                          <ProductQuickEntry
                            products={products}
                            value={{ productId: l.productId, productName: l.productName }}
                            onChange={(v) => updateStockLine(i, { productId: v.productId, productName: v.productName })}
                            canCreateProduct={canCreateProduct}
                            requireSelection
                            placeholder="Select product…"
                          />
                          <input className="field num" placeholder="Qty" value={l.quantity} onChange={(e) => updateStockLine(i, { quantity: e.target.value })} />
                          <div className="cur-input"><span className="pre">{stockCurrency === "CDF" ? "FC" : "$"}</span><input className="num" inputMode="numeric" placeholder="Unit cost" value={l.unitCost} onChange={(e) => updateStockLine(i, { unitCost: e.target.value })} /></div>
                          <button type="button" className="rm-line" onClick={() => removeStockLine(i)}><Icon name="x" size={15} /></button>
                        </div>
                        {qty > 0 && (
                          <div style={{ fontSize: 11, color: "var(--muted)", marginTop: 6 }}>
                            Goods Value: {fmt(value, value % 1 === 0 ? 0 : 2)} {stockCurrency}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  <button type="button" className="add-line" onClick={() => setStockLines((p) => [...p, { ...EMPTY_STOCK_LINE }])}><Icon name="plus" size={15} stroke={2.2} />Add Product</button>
                  {validStockLines.length > 0 && (
                    <div className="review-line" style={{ marginTop: 8, fontWeight: 700 }}>
                      <span className="rl">TOTAL OPENING GOODS VALUE</span>
                      <span className="rv num">{fmt(totalOpeningGoodsValue, totalOpeningGoodsValue % 1 === 0 ? 0 : 2)} {stockCurrency}</span>
                    </div>
                  )}
                </div>
              )}

              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button type="button" className="btn btn-primary" disabled={saving || !f.name.trim()} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Add declarer"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
