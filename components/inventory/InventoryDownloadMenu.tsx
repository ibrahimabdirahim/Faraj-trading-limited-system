"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";
import { isNextRedirectError, isStaleActionError, reloadForStaleAction } from "@/lib/nextRedirect";
import { downloadSheet, printSheet } from "@/lib/clientExport";
import type { InventoryExportResult } from "@/app/actions";

// "Download" menu for the Inventory stock sections (Declarer Stock "View All" and Central Stock), in two shapes sharing ONE implementation:
//  - variant "button" (default): the labelled "Download Inventory" control for the whole inventory (Download All).
//  - variant "icon": the compact per-row download icon (same .icon-btn look as View / Set New Price / Edit) for ONE product.
// Each choice asks the SERVER for the report (a permission-checked action reading the same canonical rows as the table), so a download is always the complete data
// for its scope — never the rows currently rendered. The popover closes after a choice, on Escape and on an outside click. The icon variant renders its popover in a portal at
// the button's screen position (re-anchored if the page moves), so a table's scroll area (.table-wrap) can neither clip it nor gain a horizontal scrollbar from it, and the row keeps its height.
export type DownloadScope = { id: string; label: string; fetchSheet: () => Promise<InventoryExportResult> };
type Format = "excel" | "csv" | "pdf" | "print";
const FORMATS: { id: Format; label: string }[] = [{ id: "excel", label: "Excel (.xlsx)" }, { id: "csv", label: "CSV (.csv)" }, { id: "pdf", label: "PDF (.pdf)" }, { id: "print", label: "Print" }];
const MENU_WIDTH = 240;

export default function InventoryDownloadMenu({ scopes, menuLabel = "Download Inventory", variant = "button", title = "Download product inventory" }: {
  scopes: DownloadScope[]; menuLabel?: string; variant?: "button" | "icon"; title?: string;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const icon = variant === "icon";

  const place = useCallback(() => {
    const r = trigger.current?.getBoundingClientRect();
    if (!r) return;
    const menuHeight = popover.current?.offsetHeight ?? 220;
    const left = Math.max(8, Math.min(window.innerWidth - MENU_WIDTH - 8, r.right - MENU_WIDTH));
    const below = r.bottom + 6, above = r.top - menuHeight - 6;
    setPos({ left, top: below + menuHeight > window.innerHeight - 8 && above > 8 ? above : below });
  }, []);
  useLayoutEffect(() => { if (open && icon) place(); }, [open, icon, place]);

  useEffect(() => {
    if (!open) return;
    const inside = (n: Node) => !!(root.current?.contains(n) || popover.current?.contains(n));
    const onDown = (e: MouseEvent | TouchEvent) => { if (!inside(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); trigger.current?.focus(); } };
    // A fixed popover must follow its button when the page, the table or the window moves (a layout shift can nudge the scroll position right after opening): re-anchor it,
    // and close it only if the button itself has left the screen.
    const onMove = () => {
      const r = trigger.current?.getBoundingClientRect();
      if (!r || r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) { setOpen(false); return; }
      place();
    };
    document.addEventListener("mousedown", onDown); document.addEventListener("touchstart", onDown); document.addEventListener("keydown", onKey);
    if (icon) { window.addEventListener("scroll", onMove, true); window.addEventListener("resize", onMove); }
    return () => {
      document.removeEventListener("mousedown", onDown); document.removeEventListener("touchstart", onDown); document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onMove, true); window.removeEventListener("resize", onMove);
    };
  }, [open, icon, place]);

  async function run(scope: DownloadScope, format: Format) {
    const key = `${scope.id}:${format}`;
    setBusy(key);
    try {
      const res = await scope.fetchSheet();
      if (!res.ok) { toast("Download failed", res.error, "err"); return; }
      if (res.sheet.productCount === 0) { toast("Nothing to download", "There is no stock to export for this selection.", "err"); return; }
      if (format === "print") { printSheet(res.sheet); setOpen(false); return; }
      const out = await downloadSheet(format, res.sheet);
      if (!out.ok) { toast("Download failed", out.error, "err"); return; }
      setOpen(false);
    } catch (err) {
      if (isNextRedirectError(err)) throw err;
      if (isStaleActionError(err)) return reloadForStaleAction();
      toast("Download failed", "Something went wrong. Please try again.", "err");
    } finally {
      setBusy(null);
    }
  }

  const items = scopes.map((s, i) => (
    <div key={s.id} role="group" aria-label={s.label} style={i > 0 ? { borderTop: "1px solid var(--border)", marginTop: 6, paddingTop: 6 } : undefined}>
      <div className="cur-select-label" style={{ padding: "6px 10px 4px", whiteSpace: "normal" }}>{s.label}</div>
      {FORMATS.map((f) => (
        <button key={f.id} type="button" role="menuitem" className="cur-select-opt" style={{ width: "100%", border: 0, background: "transparent", textAlign: "left" }}
          disabled={busy !== null} onClick={() => run(s, f.id)}>
          <span>{busy === `${s.id}:${f.id}` ? "Preparing…" : f.label}</span>
        </button>
      ))}
    </div>
  ));

  return (
    <div className={icon ? undefined : "cur-select"} style={icon ? { display: "inline-flex" } : undefined} ref={root}>
      {icon ? (
        <button ref={trigger} type="button" className="icon-btn" title={title} aria-label={title} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <Icon name="download" size={15} />
        </button>
      ) : (
        <button ref={trigger} type="button" className="cur-select-btn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          <Icon name="download" size={14} />
          <span className="cur-select-value">{menuLabel}</span>
          <Icon name="chevronDown" size={14} className={`cur-select-chevron ${open ? "open" : ""}`} />
        </button>
      )}
      {open && !icon && <div className="cur-select-menu" role="menu" style={{ minWidth: 260 }}>{items}</div>}
      {open && icon && typeof document !== "undefined" && createPortal(
        <div ref={popover} className="cur-select-menu" role="menu" style={{ position: "fixed", top: pos?.top ?? -9999, left: pos?.left ?? -9999, right: "auto", width: MENU_WIDTH, minWidth: 0, zIndex: 1000 }}>{items}</div>,
        document.body,
      )}
    </div>
  );
}
