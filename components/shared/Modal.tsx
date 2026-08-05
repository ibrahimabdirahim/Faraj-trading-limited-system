"use client";
import { useEffect, useRef } from "react";
import Icon from "@/components/shared/Icon";

// Generalizes the `.overlay/.modal/.modal-head/.modal-body/.modal-foot` structure already used
// identically by PermissionMatrixForm, AddProductForm, SupplierDetailModal, ConfirmReceiptModal,
// and ConfirmDeleteModal — same CSS classes (app/globals.css), same click-outside-to-close
// behavior. Adds Escape-to-close and body-scroll-lock, which none of the hand-rolled versions had.
export default function Modal({
  icon, title, maxWidth = 520, onClose, children, footer,
}: {
  icon?: string;
  title: React.ReactNode;
  maxWidth?: number;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    // Move focus into the dialog on open (screen readers/keyboard users otherwise stay on
    // whatever triggered it, behind an overlay that visually covers it) — no full focus-trap,
    // but this covers the common "Tab lands somewhere sane" case.
    closeRef.current?.focus();
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }} role="presentation">
      <div className="modal" style={{ maxWidth }} role="dialog" aria-modal="true" aria-label={typeof title === "string" ? title : undefined}>
        <div className="modal-head">
          {icon && <Icon name={icon} size={20} stroke={2} />}
          <h3>{title}</h3>
          <button ref={closeRef} className="close" onClick={onClose} aria-label="Close"><Icon name="x" size={18} /></button>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}
