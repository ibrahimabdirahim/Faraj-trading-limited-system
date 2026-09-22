"use client";
import { useRef, useState, type KeyboardEvent } from "react";
import Icon from "@/components/shared/Icon";
import { nextTabIndex } from "./PaymentsTypeSwitch";
import TransportPayableTable from "./TransportPayableTable";
import TransportPaymentsPanel from "./TransportPaymentsPanel";
import type { TransportPayableRow, TransportOpeningBalanceRow, TransportSourceOption } from "@/lib/transport";

type TabKey = "obligations" | "payments";
const TABS: { key: TabKey; label: string; sub: string; icon: "truck" | "coins" }[] = [
  { key: "obligations", label: "Transport Obligations", sub: "Transport costs that create amounts owed to transporters", icon: "truck" },
  { key: "payments", label: "Transport Payments", sub: "Payments made against existing transport obligations", icon: "coins" },
];

// The Transport page's ONE content area, switched by two card-style tabs (2026-09-22 redesign):
// Transport Obligations (default) | Transport Payments. A real tab pattern (role="tablist"/"tab"/
// "tabpanel", aria-selected, roving tabindex, arrow/Home/End keys — the same nextTabIndex rule
// PaymentsTypeSwitch uses) and CONDITIONAL rendering: only the active panel exists in the page, so
// the two tables are never stacked and the inactive one never renders or fetches anything.
//
// ONE source of truth: both panels are handed the SAME `rows` (getTransportPayableRows) — the
// Payments tab is nothing more than every obligation's own linked payments flattened
// (flattenTransportPaymentHistory), never a second query, never a second record.
export default function TransportWorkspace({ rows, openingBalances, sources, canCreate, canDelete, canExport, tz }: {
  rows: TransportPayableRow[]; openingBalances: TransportOpeningBalanceRow[]; sources: TransportSourceOption[];
  canCreate: boolean; canDelete: boolean; canExport?: boolean; tz: string;
}) {
  const [tab, setTab] = useState<TabKey>("obligations");
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);

  function onKeyDown(e: KeyboardEvent<HTMLButtonElement>, index: number) {
    const next = nextTabIndex(index, TABS.length, e.key);
    if (next === index) return;
    e.preventDefault();
    setTab(TABS[next].key);
    buttons.current[next]?.focus();
  }

  return (
    <>
      <div className="transport-tabs" role="tablist" aria-label="Transport views">
        {TABS.map((t, i) => (
          <button
            key={t.key} ref={(el) => { buttons.current[i] = el; }} type="button" role="tab"
            id={`transport-tab-${t.key}`} aria-selected={tab === t.key} aria-controls={`transport-panel-${t.key}`}
            tabIndex={tab === t.key ? 0 : -1} className={`transport-tab${tab === t.key ? " on" : ""}`}
            onClick={() => setTab(t.key)} onKeyDown={(e) => onKeyDown(e, i)}
          >
            <Icon name={t.icon} size={22} />
            <span><span className="transport-tab-title" style={{ display: "block" }}>{t.label}</span><span className="transport-tab-sub" style={{ display: "block" }}>{t.sub}</span></span>
          </button>
        ))}
      </div>
      <div key={tab} role="tabpanel" id={`transport-panel-${tab}`} aria-labelledby={`transport-tab-${tab}`} className="transport-panel">
        {tab === "obligations"
          ? <TransportPayableTable rows={rows} openingBalances={openingBalances} sources={sources} canCreate={canCreate} canDelete={canDelete} canExport={canExport} tz={tz} />
          : <TransportPaymentsPanel rows={rows} canDelete={canDelete} canExport={canExport} />}
      </div>
    </>
  );
}
