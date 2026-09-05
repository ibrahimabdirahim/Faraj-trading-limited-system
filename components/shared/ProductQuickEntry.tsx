"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { createProduct } from "@/app/actions";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";

// baseCost/currency are optional — only the callers that need a saved-price auto-fill (Branch
// Goods Dispatch) select them; every other consumer of this shared type (Supplier Purchases,
// Goods Received, Supplier Goods Settlement, Stock Adjustment, Inventory) omits them and simply
// never reads them, so this stays a pure additive change for those forms.
//
// lastPurchasePrice/lastPurchaseCurrency (2026-09-05) — the REAL saved-price source for Branch
// Goods Dispatch's auto-fill: this product's own most recent, non-voided Supplier Purchase
// line (see the dispatch page's own query), never Product.baseCost (a manually-set, arbitrary
// Head Office figure with no connection to what was actually paid). baseCost/currency stay
// exactly as they were — still read by the Products module itself — but RecordBranchDispatchForm
// now prefers these two fields when present, falling back to baseCost only for a product that
// has genuinely never been purchased from a supplier yet.
export type ProductOption = { id: string; name: string; unit: string; barcode: string | null; baseCost?: number; currency?: string; lastPurchasePrice?: number; lastPurchaseCurrency?: string };
export type ProductQuickEntryValue = { productId: string | null; productName: string };

// One shared search/select/manual-entry/quick-create product field, used identically across
// Supplier Purchases, Branch Goods Dispatch, Supplier Goods Settlement, and Daily Reports —
// see ProductQuickEntry's own plan for why. Filters the already-loaded `products` prop
// client-side (same match rule as ProductsTable's own filter) — no network request fires on
// typing or searching; the only call this makes is the one-time createProduct on "Save Product".
// Manual entry (typing a name that's never selected or saved) is always possible regardless of
// `canCreateProduct` — that flag only gates the quick-create affordance, never search/select/type
// — UNLESS `requireSelection` is set (Goods Received, Stock Adjustment: these drive real
// StockReceipt/StockMovement rows, so they need a real productId, never free text). This
// component still never blocks typing/searching in that mode — it can't, since the
// caller owns submission — it only changes the placeholder and shows a hint when typed text
// hasn't resolved to a real product, so a row that would otherwise silently vanish from the
// caller's own "must have a productId" validation is explained instead.
export default function ProductQuickEntry({
  products, value, onChange, onProductCreated, canCreateProduct, requireSelection = false,
  placeholder = requireSelection ? "Search product…" : "Search product or type product name…",
  onDeclarationPurchase,
}: {
  products: ProductOption[];
  value: ProductQuickEntryValue;
  onChange: (v: ProductQuickEntryValue) => void;
  onProductCreated?: (p: ProductOption) => void;
  canCreateProduct: boolean;
  requireSelection?: boolean;
  placeholder?: string;
  // Opt-in only (Record Purchase) — renders a "+ Declaration Purchase" row at the bottom of the
  // results dropdown, visually separated from real products, that calls this instead of
  // selecting a product. Omitted everywhere else, so every other caller (Goods Received, Branch
  // Goods Dispatch, Supplier Goods Settlement, Daily Reports, Stock Adjustment, Inventory) is
  // byte-identical to before this prop existed.
  onDeclarationPurchase?: () => void;
}) {
  const [query, setQuery] = useState(value.productName);
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [adding, setAdding] = useState(false);
  const [newCode, setNewCode] = useState("");
  const [creating, setCreating] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // The portaled dropdown lives outside boxRef in the DOM, so the outside-click check below
  // needs its own ref too, or every click on a result item would look like an outside click.
  const resultsRef = useRef<HTMLDivElement>(null);
  // The dropdown is portaled to document.body and positioned via these fixed-viewport
  // coordinates, computed from the input's own position — every line-item row this sits in
  // (bd-line-row, gs-line-row, pl-line-row, rcpt-row) lives inside a modal with
  // `overflow:hidden` and/or a scrollable rows list with `overflow-y:auto`, either of which
  // would silently clip a plain `position:absolute` dropdown into invisibility.
  const [coords, setCoords] = useState<{ top: number; left: number; width: number } | null>(null);

  function openDropdown() {
    const rect = inputRef.current?.getBoundingClientRect();
    if (rect) setCoords({ top: rect.bottom + 4, left: rect.left, width: rect.width });
    setOpen(true);
  }

  // Keeps the visible text in sync when the parent resets/clears this row's value from outside
  // (e.g. after the form submits), without fighting the user's own typing otherwise — adjusted
  // during render (React's recommended pattern for this), not in an effect, so it can't cause an
  // extra flicker render on every keystroke.
  const [prevProductName, setPrevProductName] = useState(value.productName);
  if (value.productName !== prevProductName) {
    setPrevProductName(value.productName);
    setQuery(value.productName);
  }

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      const t = e.target as Node;
      const insideBox = boxRef.current?.contains(t);
      const insideResults = resultsRef.current?.contains(t);
      if (!insideBox && !insideResults) { setOpen(false); setAdding(false); }
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  // Re-anchors the dropdown on scroll/resize (capture:true catches scrolling in any ancestor,
  // not just window) instead of closing it — a row's own hint text appearing/disappearing as
  // you type can shift layout enough to trigger the browser's own focus-follow auto-scroll,
  // which would otherwise close the dropdown out from under a keystroke that's still in flight.
  useEffect(() => {
    if (!open) return;
    function reposition() {
      const rect = inputRef.current?.getBoundingClientRect();
      if (rect) setCoords({ top: rect.bottom + 4, left: rect.left, width: rect.width });
    }
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => { window.removeEventListener("scroll", reposition, true); window.removeEventListener("resize", reposition); };
  }, [open]);

  const q = query.trim().toLowerCase();
  const matches = q ? products.filter((p) => `${p.name} ${p.barcode ?? ""}`.toLowerCase().includes(q)) : products;
  const exactMatch = q.length > 0 && products.some((p) => p.name.toLowerCase() === q);
  const showAddRow = canCreateProduct && q.length > 0 && !exactMatch;
  const declarationRowIndex = matches.length + (showAddRow ? 1 : 0);
  const rowCount = declarationRowIndex + (onDeclarationPurchase ? 1 : 0);

  function selectProduct(p: ProductOption) {
    setQuery(p.name);
    onChange({ productId: p.id, productName: p.name });
    setOpen(false); setActiveIndex(-1);
  }

  function handleQueryChange(v: string) {
    setQuery(v);
    openDropdown();
    setActiveIndex(-1);
    // Any edit to the text deselects a previously-confirmed product — the visible text no
    // longer necessarily still means that exact registered product.
    const stillSelected = value.productId && products.find((p) => p.id === value.productId)?.name === v;
    onChange({ productId: stillSelected ? value.productId : null, productName: v });
  }

  function openAdd() {
    setAdding(true);
    setNewCode("");
    setOpen(false);
  }

  async function createInline() {
    const name = query.trim();
    if (!name) { toast("Name required", "Enter a product name", "err"); return; }
    setCreating(true);
    try {
      const res = await createProduct({ name, baseCost: 0, currency: "CDF", unit: "Unit", barcode: newCode.trim() || undefined, status: "Active" });
      if (res.ok && res.id) {
        const created: ProductOption = { id: res.id, name, unit: "Unit", barcode: newCode.trim() || null };
        onProductCreated?.(created);
        selectProduct(created);
        setAdding(false); setNewCode("");
        toast("Product added", created.name);
      } else {
        toast("Could not add product", res.error, "err");
      }
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Could not add product", "Something went wrong. Please try again.", "err");
    } finally {
      setCreating(false);
    }
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (!open) { if (e.key === "ArrowDown") openDropdown(); return; }
    if (e.key === "Escape") { setOpen(false); setActiveIndex(-1); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); setActiveIndex((i) => Math.min(i + 1, rowCount - 1)); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); setActiveIndex((i) => Math.max(i - 1, 0)); return; }
    if (e.key === "Enter" && activeIndex >= 0) {
      e.preventDefault();
      if (activeIndex < matches.length) selectProduct(matches[activeIndex]);
      else if (showAddRow && activeIndex === matches.length) openAdd();
      else if (onDeclarationPurchase && activeIndex === declarationRowIndex) { setOpen(false); onDeclarationPurchase(); }
    }
  }

  if (adding) {
    return (
      <div ref={boxRef} className="pqe-add">
        <input className="field" placeholder="Product name" value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
        <input className="field" placeholder="Product code (optional)" value={newCode} onChange={(e) => setNewCode(e.target.value)} />
        <div className="pqe-add-actions">
          <button type="button" className="btn btn-primary" disabled={creating || !query.trim()} onClick={createInline}>{creating ? "Saving…" : "Save Product"}</button>
          <button type="button" className="btn" onClick={() => setAdding(false)}>Cancel</button>
        </div>
      </div>
    );
  }

  return (
    <div ref={boxRef} className="pqe-box">
      <div className="pqe-input-wrap">
        <input
          ref={inputRef}
          className="field"
          placeholder={placeholder}
          value={query}
          onChange={(e) => handleQueryChange(e.target.value)}
          onFocus={openDropdown}
          onKeyDown={onKeyDown}
        />
        {value.productId && (
          <span className="pqe-selected" title="Linked to a registered product"><Icon name="check" size={12} stroke={2.5} /></span>
        )}
      </div>
      {requireSelection && !value.productId && query.trim().length > 0 && (
        <div className="pqe-hint">Select {canCreateProduct ? "or create " : ""}a matching product from the list.</div>
      )}
      {open && coords && typeof document !== "undefined" && createPortal(
        <div ref={resultsRef} className="pqe-results" style={{ position: "fixed", top: coords.top, left: coords.left, width: coords.width }}>
          {matches.length === 0 && <div className="pqe-empty">No matching product found</div>}
          {matches.map((p, i) => (
            <button
              type="button" key={p.id}
              className={`pqe-item${i === activeIndex ? " active" : ""}`}
              onMouseEnter={() => setActiveIndex(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => selectProduct(p)}
            >
              <span className="pqe-item-name">{p.name}</span>
              {p.barcode && <span className="pqe-item-sub">{p.barcode}</span>}
            </button>
          ))}
          {showAddRow && (
            <button
              type="button"
              className={`pqe-item pqe-add-row${matches.length === activeIndex ? " active" : ""}`}
              onMouseEnter={() => setActiveIndex(matches.length)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={openAdd}
            >
              <Icon name="plus" size={13} stroke={2.2} /> Add &quot;{query.trim()}&quot; as new product
            </button>
          )}
          {onDeclarationPurchase && (
            <button
              type="button"
              className={`pqe-item pqe-declaration-row${declarationRowIndex === activeIndex ? " active" : ""}`}
              onMouseEnter={() => setActiveIndex(declarationRowIndex)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => { setOpen(false); onDeclarationPurchase(); }}
            >
              <Icon name="file" size={13} stroke={2.2} /> + Declaration Purchase
            </button>
          )}
        </div>,
        document.body
      )}
    </div>
  );
}
