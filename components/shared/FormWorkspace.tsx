"use client";
import { useEffect, useId, useRef } from "react";
import Icon from "@/components/shared/Icon";

// The ONE full-screen form workspace (2026-09-24 "Full-screen form / workspace design system").
//
// Renders the app's existing `.overlay/.modal/.modal-head/.modal-body/.modal-foot` structure with
// the `overlay-ws` / `modal-ws` design-system classes (app/globals.css), so a substantial form
// occupies the whole application workspace — the content area beside the sidebar on desktop, the
// entire VISIBLE viewport on phones (the overlay is fixed/inset:0 and, when the software keyboard is
// up, sized by the --vv-h/--vv-top visual-viewport vars — components/shared/ViewportVars — so the
// footer rides above the keyboard on iOS as it does on Android; the modal fills 100% of it;
// safe-area aware; above the app bars) — with a fixed header,
// the ONLY scroll region in the body, and a pinned action footer. Every hand-rolled substantial
// form in the app uses the same two classes for the same presentation; this component adds the
// behaviour on top: Escape closes, focus moves into the dialog on open, body scroll is locked,
// and the dialog is labelled for assistive technology.
//
// Presentation only: what a form submits, validates or authorizes is entirely its own.
export default function FormWorkspace({
  icon, title, subtitle, meta, header, onClose, onBack, footer, children, closeLabel = "Close", bodyClassName,
}: {
  // Extra class on the scroll body — "txf" puts the body on the transaction-form design
  // (section cards, compact fields, lined product grid — see the .txf block in app/globals.css).
  bodyClassName?: string;
  icon?: string;
  title: React.ReactNode;
  // One line under the title — e.g. "Branch: Luilu 1".
  subtitle?: React.ReactNode;
  // Right-side context chip in the header (e.g. the business date), hidden on phones.
  meta?: React.ReactNode;
  // Extra chrome pinned under the header (a stepper, a badge row…), never part of the scroll region.
  header?: React.ReactNode;
  onClose: () => void;
  // Optional "← Back" in the header; defaults to none (the footer usually owns Back/Continue).
  onBack?: () => void;
  footer?: React.ReactNode;
  children: React.ReactNode;
  closeLabel?: string;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  // The latest onClose, read by the one Escape listener below. Callers pass an inline arrow
  // (`onClose={() => setOpen(false)}`), so its identity changes on every render; keeping it in a
  // ref lets the mount effect run ONCE instead of re-running — and re-focusing the close button,
  // stealing the caret from whatever field the user was typing in — after every keystroke
  // (2026-10-07 "numeric input focus" fix: that re-run was the root cause of the double-click).
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onCloseRef.current(); };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Focus lands on the close control (always present, always first in tab order) so keyboard
    // and screen-reader users start inside the workspace rather than behind it — on OPEN only.
    closeRef.current?.focus();
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = prevOverflow; };
  }, []);

  return (
    <div className="overlay overlay-ws" data-ws-managed="" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }} role="presentation">
      <div className="modal modal-ws" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="modal-head">
          {onBack && <button type="button" className="btn ws-back" onClick={onBack} aria-label="Back"><Icon name="chevronDown" size={16} style={{ transform: "rotate(90deg)" }} />Back</button>}
          {icon && <Icon name={icon} size={20} stroke={2} />}
          <div className="ws-title">
            <h3 id={titleId}>{title}</h3>
            {subtitle && <div className="ws-subtitle">{subtitle}</div>}
          </div>
          {meta && <div className="ws-meta">{meta}</div>}
          <button ref={closeRef} type="button" className="close" onClick={onClose} aria-label={closeLabel}><Icon name="x" size={18} /></button>
        </div>
        {header}
        <div className={bodyClassName ? `modal-body ${bodyClassName}` : "modal-body"}>{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}
