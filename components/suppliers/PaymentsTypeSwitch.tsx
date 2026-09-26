"use client";
import { useRef, useState, type KeyboardEvent } from "react";

export type PaymentsTypeTab = { key: string; label: string; action: React.ReactNode; panel: React.ReactNode; icon?: React.ReactNode };

// WAI-ARIA Tabs keyboard rule on a roving tabindex: Left/Right cycle through the tabs, Home/End
// jump to the first/last one, anything else leaves the selection alone. Pure and exported so it
// can be unit-tested without a DOM.
export function nextTabIndex(current: number, count: number, key: string): number {
  switch (key) {
    case "ArrowRight": return (current + 1) % count;
    case "ArrowLeft": return (current - 1 + count) % count;
    case "Home": return 0;
    case "End": return count - 1;
    default: return current;
  }
}

// The in-page tab switcher for a transaction section that holds several transaction TYPES —
// Suppliers → Payments: Pay Supplier | Receive Cash | Declarer Payments (§1 of the 2026-09-12
// Declarer Payment UI spec, extended 2026-09-22); Branches → Payments: Branch Payment | Give Cash
// (2026-09-22). Deliberately NOT a new top-level entry in SupplierTabs/BranchAccountsTabs, which
// are different, higher-level tab lists. Only ONE tab's action+panel is shown at a time and each
// tab's own data is already scoped to exactly one transaction type before it ever reaches this
// component — it only ever shows what it's given, it never filters or mixes rows itself.
//
// A real tab pattern (role="tablist"/"tab"/"tabpanel", aria-selected, aria-controls, roving
// tabindex, arrow/Home/End keys) — not just styled buttons. Every tab button is type="button", so
// switching can never submit a surrounding form.
//
// Inactive panels: by default they stay MOUNTED but `hidden` (switching never loses a panel's
// client-side state — the Supplier page relies on this). `unmountInactive` instead renders ONLY
// the active panel, so an inactive table isn't in the page at all and never runs its own data
// fetches (server-verified totals etc.) for a view nobody is looking at — the Branch Payments
// page uses this, since its two tables each fetch their own totals on mount.
// `variant="brand"` (2026-09-25 Transport page): the SAME segmented control, same markup and
// keyboard rules, with the larger brand-filled active pill (.seg.seg-brand in globals.css) and an
// optional icon per tab — used where a section's tabs are its primary navigation (Transport:
// Drivers List | Transport Transactions | Transport Payments). Default rendering is unchanged.
export default function PaymentsTypeSwitch({ tabs, unmountInactive = false, idPrefix = "payments-type", label = "Transaction type", variant = "default" }: {
  tabs: PaymentsTypeTab[]; unmountInactive?: boolean; idPrefix?: string; label?: string; variant?: "default" | "brand";
}) {
  const [tab, setTab] = useState(tabs[0]?.key);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = nextTabIndex(index, tabs.length, e.key);
    if (next === index) return;
    e.preventDefault();
    setTab(tabs[next].key);
    buttons.current[next]?.focus();
  }

  return (
    <>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: 12, marginBottom: 16 }}>
        <div className={variant === "brand" ? "seg seg-brand" : "seg"} role="tablist" aria-label={label} style={{ width: "fit-content" }}>
          {tabs.map((t, i) => (
            <button
              key={t.key} ref={(el) => { buttons.current[i] = el; }} type="button" role="tab"
              id={`${idPrefix}-tab-${t.key}`} aria-selected={tab === t.key} aria-controls={`${idPrefix}-panel-${t.key}`}
              tabIndex={tab === t.key ? 0 : -1} className={tab === t.key ? "on" : ""}
              onClick={() => setTab(t.key)} onKeyDown={(e) => onKeyDown(e, i)}
            >{t.icon}{t.label}</button>
          ))}
        </div>
        {/* ONE group, so however many buttons an action slot holds they sit together on the right
            (gap 9px, same as .head-actions) — never spread apart as separate children of the
            space-between row above. Wraps as a unit on a narrow screen. */}
        <div style={{ display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap" }}>
          {tabs.find((t) => t.key === tab)?.action}
        </div>
      </div>
      {tabs.map((t) => (unmountInactive && tab !== t.key) ? null : (
        <div key={t.key} role="tabpanel" id={`${idPrefix}-panel-${t.key}`} aria-labelledby={`${idPrefix}-tab-${t.key}`} hidden={tab !== t.key}>{t.panel}</div>
      ))}
    </>
  );
}
