"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createDistribution, updateDistribution } from "@/app/actions";
import { fmt } from "@/lib/format";
import { calculateLineTotal } from "@/lib/calc";
import ProductQuickEntry, { type ProductOption } from "@/components/shared/ProductQuickEntry";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

type Option = { id: string; name: string };
// unitCost/costCurrency/stockValue mirror lib/distribution.ts's WarehouseStockRow — this is the
// Warehouse Manager's view, so there is deliberately no selling-price field anywhere on this type
// or in this form (see the module comment on setBranchPrice in app/actions.ts).
type StockRow = { productId: string; productName: string; unit: string; available: number; unitCost: number; costCurrency: string; stockValue: number };
// productName only drives ProductQuickEntry's own display/search text, never sent to the server
// — this form requires a real registered product (it drives a real StockMovement/stock draw
// from the warehouse), so productId must resolve to a real Product before a row is valid.
type Row = { branchIds: string[]; productId: string; productName: string; quantity: string };
type EditingDistribution = {
  id: string; version: number; warehouseBranchId: string; date: string; note: string;
  lines: { branchId: string; productId: string; quantity: number }[];
};

const today = () => new Date().toISOString().slice(0, 10);
const parseNum = (s: string) => Number(String(s).replace(/[^0-9.]/g, "")) || 0;
const emptyRow = (branchIds: string[]): Row => ({ branchIds, productId: "", productName: "", quantity: "" });

// A row's destination — one or several branches, both selected the same way (checkbox list).
// Picking exactly one branch is just the n=1 case of the same control.
function BranchMultiSelect({ branches, selected, onChange }: { branches: Option[]; selected: string[]; onChange: (ids: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function onDocMouseDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onDocMouseDown);
    return () => document.removeEventListener("mousedown", onDocMouseDown);
  }, [open]);

  function toggle(id: string) {
    onChange(selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id]);
  }

  const names = selected.map((id) => branches.find((b) => b.id === id)?.name).filter(Boolean) as string[];
  const label = names.length === 0 ? "Select branch(es)…" : names.length <= 2 ? names.join(", ") : `${names.length} branches`;

  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button
        type="button" className="field"
        style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6, cursor: "pointer", width: "100%", textAlign: "left" }}
        onClick={() => setOpen((o) => !o)}
      >
        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: names.length ? "var(--text)" : "var(--muted)" }}>{label}</span>
        <Icon name="chevronDown" size={14} />
      </button>
      {open && (
        <div style={{ position: "absolute", top: "calc(100% + 4px)", left: 0, zIndex: 30, minWidth: 200, maxHeight: 220, overflowY: "auto", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 8, boxShadow: "0 8px 24px rgba(0,0,0,0.18)", padding: 6 }}>
          {branches.map((b) => (
            <label key={b.id} style={{ display: "flex", alignItems: "center", gap: 8, padding: "6px 8px", borderRadius: 6, cursor: "pointer", fontSize: 13, whiteSpace: "nowrap" }}>
              <input type="checkbox" checked={selected.includes(b.id)} onChange={() => toggle(b.id)} style={{ margin: 0 }} />
              {b.name}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

export default function NewDistributionForm({
  warehouses, branches, products, stockByWarehouse, distribution, trigger, canCreateProduct = false,
}: {
  warehouses: Option[]; branches: Option[]; products: ProductOption[];
  stockByWarehouse: Record<string, StockRow[]>;
  distribution?: EditingDistribution;
  trigger?: React.ReactNode;
  canCreateProduct?: boolean;
}) {
  const router = useRouter();
  const editing = !!distribution;
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [warehouseBranchId, setWarehouseBranchId] = useState(distribution?.warehouseBranchId ?? warehouses[0]?.id ?? "");
  const [date, setDate] = useState(distribution?.date ?? today());
  const [note, setNote] = useState(distribution?.note ?? "");
  const [rows, setRows] = useState<Row[]>(
    distribution?.lines.length
      ? distribution.lines.map((l) => ({ branchIds: [l.branchId], productId: l.productId, productName: products.find((p) => p.id === l.productId)?.name ?? "", quantity: String(l.quantity) }))
      : [emptyRow(branches[0] ? [branches[0].id] : [])]
  );
  // Own copy of the product catalogue, seeded from the `products` prop, so a product quick-
  // created in one row is immediately selectable in every other row without a page refetch.
  const [productList, setProductList] = useState<ProductOption[]>(products);

  const availableByProduct = useMemo(() => {
    const stockRows = stockByWarehouse[warehouseBranchId] ?? [];
    return new Map(stockRows.map((r) => [r.productId, r.available]));
  }, [stockByWarehouse, warehouseBranchId]);

  const costByProduct = useMemo(() => {
    const stockRows = stockByWarehouse[warehouseBranchId] ?? [];
    return new Map(stockRows.map((r) => [r.productId, { unitCost: r.unitCost, currency: r.costCurrency }]));
  }, [stockByWarehouse, warehouseBranchId]);

  // A row sends its quantity to EACH selected branch, so it draws (quantity × branch count)
  // from the warehouse. Remaining stock for a row = warehouse availability for that product
  // minus every OTHER row's draw on the same product — counts down live as the same product is
  // allocated across multiple rows/branches within one transaction.
  function remainingFor(rowIndex: number, productId: string): number | null {
    if (!productId) return null;
    const total = availableByProduct.get(productId) ?? 0;
    const usedElsewhere = rows.reduce((sum, r, i) => (i !== rowIndex && r.productId === productId ? sum + parseNum(r.quantity) * r.branchIds.length : sum), 0);
    return total - usedElsewhere;
  }

  const totals = useMemo(() => {
    const valid = rows.filter((r) => r.branchIds.length > 0 && r.productId && parseNum(r.quantity) > 0);
    let stockValueCdf = 0, stockValueUsd = 0;
    for (const r of valid) {
      const cost = costByProduct.get(r.productId);
      if (!cost) continue;
      const value = calculateLineTotal(parseNum(r.quantity) * r.branchIds.length, cost.unitCost);
      if (cost.currency === "USD") stockValueUsd += value; else stockValueCdf += value;
    }
    return {
      branches: new Set(valid.flatMap((r) => r.branchIds)).size,
      products: new Set(valid.map((r) => r.productId)).size,
      quantity: valid.reduce((a, r) => a + parseNum(r.quantity) * r.branchIds.length, 0),
      stockValueCdf, stockValueUsd,
    };
  }, [rows, costByProduct]);

  function reset() {
    setWarehouseBranchId(warehouses[0]?.id ?? ""); setDate(today()); setNote("");
    setRows([emptyRow(branches[0] ? [branches[0].id] : [])]);
  }

  function addRow() {
    setRows((p) => [...p, emptyRow(p[p.length - 1]?.branchIds ?? (branches[0] ? [branches[0].id] : []))]);
  }

  async function save() {
    setError(null);
    const startedRows = rows.filter((r) => r.productName.trim() || r.quantity.trim());
    if (startedRows.some((r) => !r.productId)) {
      setError("Select or create a matching product for every row — free text alone isn't enough here, since this moves real stock.");
      return;
    }
    // Expand each row's selected branches into individual (branch, product, quantity) lines —
    // a row with 2 branches selected produces 2 lines, each with the row's own quantity — then
    // merge lines sharing the same branch+product (e.g. across two rows) before submitting.
    const merged = new Map<string, { branchId: string; productId: string; quantity: number }>();
    for (const r of rows) {
      if (!r.productId || parseNum(r.quantity) <= 0) continue;
      for (const branchId of r.branchIds) {
        const key = `${branchId}:${r.productId}`;
        const existingLine = merged.get(key);
        merged.set(key, existingLine ? { ...existingLine, quantity: existingLine.quantity + parseNum(r.quantity) } : { branchId, productId: r.productId, quantity: parseNum(r.quantity) });
      }
    }
    const lines = [...merged.values()];
    if (!warehouseBranchId || lines.length === 0) {
      setError("Warehouse and at least one branch/product/quantity row are required.");
      return;
    }
    if (lines.some((l) => l.branchId === warehouseBranchId)) { setError("The warehouse and destination branch must be different."); return; }
    // Same check the server re-verifies before actually saving (see createDistribution/
    // updateDistribution in app/actions.ts) — done here too so a user seeing the "Available"
    // column go red gets stopped immediately, without a round trip just to be told the same
    // thing. Reports every product that's short, not just the first.
    const neededByProduct = new Map<string, number>();
    for (const l of lines) neededByProduct.set(l.productId, (neededByProduct.get(l.productId) ?? 0) + l.quantity);
    const shortfalls: string[] = [];
    for (const [productId, needed] of neededByProduct) {
      const available = availableByProduct.get(productId) ?? 0;
      if (needed > available) {
        const name = productList.find((p) => p.id === productId)?.name ?? "a product";
        shortfalls.push(`${name} — only ${available} available, ${needed} requested`);
      }
    }
    if (shortfalls.length > 0) {
      setError(shortfalls.length === 1 ? `Cannot distribute: ${shortfalls[0]}.` : `Cannot distribute — ${shortfalls.length} products exceed available warehouse stock: ${shortfalls.join("; ")}.`);
      return;
    }
    setSaving(true);
    try {
      const input = { warehouseBranchId, date, note, lines };
      const res = editing ? await updateDistribution({ ...input, id: distribution.id, version: distribution.version }) : await createDistribution(input);
      if (res.ok) {
        setOpen(false);
        if (!editing) reset();
        toast(editing ? "Distribution updated" : "Distribution created as draft", "Submit it for approval when ready");
        router.refresh();
      } else setError(res.error ?? "Could not save this distribution.");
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
        <button className="btn btn-primary" onClick={() => setOpen(true)}><Icon name="plus" className="ico" size={16} />New Distribution</button>
      )}
      {open && (
        <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
          <div className="modal" style={{ maxWidth: 820 }}>
            <div className="modal-head"><Icon name="transfer" size={20} stroke={2} /><h3>{editing ? "Edit Distribution" : "New Distribution"}</h3>
              <button className="close" onClick={() => setOpen(false)}><Icon name="x" size={18} /></button></div>
            <div className="modal-body">
              <div className="field-row">
                <div className="fg"><label className="field-label">Warehouse</label>
                  <select className="field" value={warehouseBranchId} onChange={(e) => setWarehouseBranchId(e.target.value)}>
                    {warehouses.length === 0 && <option value="">No warehouse configured</option>}
                    {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                  </select>
                </div>
                <div className="fg" style={{ maxWidth: 160 }}><label className="field-label">Date</label>
                  <input type="date" className="field num" value={date} onChange={(e) => setDate(e.target.value)} /></div>
              </div>

              <label className="field-label">Branches &amp; products</label>
              <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: -4, marginBottom: 6 }}>Select one branch, or several to send the same product/quantity to each.</div>
              {branches.length === 0 ? (
                <div className="notice"><Icon name="alert" className="ico" size={18} /><div>No destination branches configured yet.</div></div>
              ) : (
                <div style={{ marginTop: 4 }}>
                  <div className="table-wrap" style={{ overflowX: "auto" }}>
                    <table>
                      <thead>
                        <tr>
                          <th style={{ minWidth: 180 }}>Branch(es)</th>
                          <th style={{ minWidth: 160 }}>Product</th>
                          <th className="num" style={{ minWidth: 90 }}>Available</th>
                          <th className="num" style={{ minWidth: 100 }}>Send Qty</th>
                          <th className="num" style={{ minWidth: 100 }}>Unit Cost</th>
                          <th className="num" style={{ minWidth: 110 }}>Stock Value</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r, i) => {
                          const remaining = remainingFor(i, r.productId);
                          const drawn = parseNum(r.quantity) * r.branchIds.length;
                          const over = remaining !== null && drawn > remaining;
                          const cost = costByProduct.get(r.productId);
                          return (
                            <tr key={i}>
                              <td>
                                <BranchMultiSelect branches={branches} selected={r.branchIds} onChange={(ids) => setRows((p) => p.map((x, j) => j === i ? { ...x, branchIds: ids } : x))} />
                              </td>
                              <td>
                                <ProductQuickEntry
                                  products={productList}
                                  value={{ productId: r.productId || null, productName: r.productName }}
                                  onChange={(v) => setRows((p) => p.map((x, j) => j === i ? { ...x, productId: v.productId ?? "", productName: v.productName } : x))}
                                  onProductCreated={(p) => setProductList((prev) => [...prev, p])}
                                  canCreateProduct={canCreateProduct}
                                  requireSelection
                                />
                              </td>
                              <td className="num" style={{ color: over ? "var(--crit)" : "var(--muted)", fontSize: 12.5 }}>
                                {remaining !== null ? fmt(remaining) : "—"}
                              </td>
                              <td>
                                <input className="field num" placeholder="Qty" value={r.quantity} onChange={(e) => setRows((p) => p.map((x, j) => j === i ? { ...x, quantity: e.target.value } : x))} style={over ? { borderColor: "var(--crit)" } : undefined} />
                                {r.branchIds.length > 1 && (
                                  <div style={{ fontSize: 10.5, color: "var(--muted)", marginTop: 2 }}>× {r.branchIds.length} branches = {fmt(drawn)}</div>
                                )}
                              </td>
                              <td className="num" style={{ fontSize: 12.5, color: "var(--muted)" }}>
                                {cost ? `${fmt(cost.unitCost)} ${cost.currency}` : "—"}
                              </td>
                              <td className="num" style={{ fontSize: 12.5, fontWeight: 640 }}>
                                {cost && drawn > 0 ? `${fmt(drawn * cost.unitCost)} ${cost.currency}` : "—"}
                              </td>
                              <td>
                                <button className="rm-line" onClick={() => setRows((p) => p.filter((_, j) => j !== i))}><Icon name="x" size={15} /></button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  <button className="add-line" onClick={addRow}><Icon name="plus" size={15} stroke={2.2} />Add row</button>

                  <div style={{ marginTop: 14, padding: "10px 14px", background: "var(--panel-2, rgba(0,0,0,0.03))", borderRadius: 8, fontSize: 12.5, color: "var(--muted)", display: "flex", gap: 18, flexWrap: "wrap" }}>
                    <span>Total branches: <b style={{ color: "var(--text)" }}>{totals.branches}</b></span>
                    <span>Total products: <b style={{ color: "var(--text)" }}>{totals.products}</b></span>
                    <span>Total quantity: <b style={{ color: "var(--text)" }}>{fmt(totals.quantity)}</b></span>
                    <span>Total stock value: <b style={{ color: "var(--text)" }}>
                      {totals.stockValueCdf ? `${fmt(totals.stockValueCdf)} CDF` : ""}
                      {totals.stockValueCdf && totals.stockValueUsd ? " · " : ""}
                      {totals.stockValueUsd ? `$${fmt(totals.stockValueUsd, 2)}` : ""}
                      {!totals.stockValueCdf && !totals.stockValueUsd ? "0 CDF" : ""}
                    </b></span>
                  </div>
                </div>
              )}

              <label className="field-label" style={{ marginTop: 14 }}>Notes</label>
              <textarea className="field" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
              {error && <p style={{ color: "var(--crit)", fontSize: 12.5, marginTop: 10 }}>{error}</p>}
            </div>
            <div className="modal-foot"><button className="btn" onClick={() => setOpen(false)}>Cancel</button><div className="spacer" /><button className="btn btn-primary" disabled={saving} onClick={save}>{saving ? "Saving…" : editing ? "Save changes" : "Create draft"}</button></div>
          </div>
        </div>
      )}
    </>
  );
}
