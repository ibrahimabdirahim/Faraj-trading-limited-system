"use client";
import { useEffect, useId, useRef, useState } from "react";
import Icon from "@/components/shared/Icon";
import { CURRENCY_OPTIONS, type CurrencyCode } from "@/lib/currencyOptions";

// Compact display-currency dropdown (2026-10-19 "Declarer Stock currency selector"): a button showing
// the selected code, a listbox of the supported currencies (code + name, checkmark on the selected
// one). Mouse, touch and keyboard (ArrowUp/Down, Home/End, Enter/Space, Escape, Tab closes), with
// the listbox/option roles and aria-* the pattern expects. Purely presentational — it never persists
// a preference; the owner passes `value` and gets `onChange`.
export default function CurrencySelect({ value, onChange, label = "Currency", options = CURRENCY_OPTIONS, id }: {
  value: CurrencyCode; onChange: (c: CurrencyCode) => void; label?: string; options?: readonly { code: CurrencyCode; name: string }[]; id?: string;
}) {
  const autoId = useId(); const baseId = id ?? autoId;
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(Math.max(0, options.findIndex((o) => o.code === value)));
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => { if (root.current && !root.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDown); document.addEventListener("touchstart", onDown);
    return () => { document.removeEventListener("mousedown", onDown); document.removeEventListener("touchstart", onDown); };
  }, [open]);

  const choose = (code: CurrencyCode) => { if (code !== value) onChange(code); setOpen(false); button.current?.focus(); };
  const onKeyDown = (e: React.KeyboardEvent) => {
    const max = options.length - 1;
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) { e.preventDefault(); setActive(Math.max(0, options.findIndex((o) => o.code === value))); setOpen(true); }
      return;
    }
    switch (e.key) {
      case "ArrowDown": e.preventDefault(); setActive((i) => Math.min(max, i + 1)); break;
      case "ArrowUp": e.preventDefault(); setActive((i) => Math.max(0, i - 1)); break;
      case "Home": e.preventDefault(); setActive(0); break;
      case "End": e.preventDefault(); setActive(max); break;
      case "Enter": case " ": e.preventDefault(); choose(options[active].code); break;
      case "Escape": e.preventDefault(); setOpen(false); button.current?.focus(); break;
      case "Tab": setOpen(false); break;
    }
  };
  const selected = options.find((o) => o.code === value) ?? options[0];

  return (
    <div className="cur-select" ref={root} onKeyDown={onKeyDown}>
      <span className="cur-select-label" id={`${baseId}-label`}>{label}</span>
      <button ref={button} type="button" className="cur-select-btn" aria-haspopup="listbox" aria-expanded={open} aria-labelledby={`${baseId}-label ${baseId}-value`} aria-controls={`${baseId}-listbox`} onClick={() => setOpen((o) => !o)}>
        <span id={`${baseId}-value`} className="cur-select-value" title={selected.name}>{selected.code}</span>
        <Icon name="chevronDown" size={14} className={`cur-select-chevron ${open ? "open" : ""}`} />
      </button>
      {open && (
        <ul className="cur-select-menu" role="listbox" id={`${baseId}-listbox`} aria-labelledby={`${baseId}-label`} aria-activedescendant={`${baseId}-opt-${options[active]?.code}`} tabIndex={-1}>
          {options.map((o, i) => {
            const isSelected = o.code === value;
            return (
              <li key={o.code} id={`${baseId}-opt-${o.code}`} role="option" aria-selected={isSelected} className={`cur-select-opt ${isSelected ? "selected" : ""} ${i === active ? "active" : ""}`}
                onMouseEnter={() => setActive(i)} onMouseDown={(e) => { e.preventDefault(); choose(o.code); }}>
                <span className="cur-select-code">{o.code}</span>
                <span className="cur-select-name">{o.name}</span>
                <span className="cur-select-check" aria-hidden="true">{isSelected && <Icon name="check" size={14} stroke={2.5} />}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
