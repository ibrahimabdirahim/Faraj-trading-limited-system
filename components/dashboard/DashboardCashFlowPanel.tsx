"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import { getCashFlowChartDataAction } from "@/app/actions";
import { fmt, todayInZone } from "@/lib/format";
import { isNextRedirectError } from "@/lib/nextRedirect";

type Window = 7 | 30 | 90;
type Currency = "CDF" | "USD";

// Anchored on todayInZone(tz) (the COMPANY calendar day), never the browser's own ambient
// `new Date()` — see lib/format.ts's todayInZone for the real, previously-shipped bug this
// pattern replaces app-wide (2026-09-16 "Trace One Wrong Date Against Audit Log").
function daysAgo(n: number, tz: string): string {
  const [y, m, day] = todayInZone(tz).split("-").map(Number);
  const d = new Date(y, m - 1, day - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function amt(n: number): string {
  return n < 0 ? `-${fmt(Math.abs(n))}` : fmt(n);
}

// Dashboard "Cash Flow" panel (§4) — replaces the old "Branch Cash Collection" bar chart in the
// same DashboardCharts grid slot. Reads getCashFlowChartDataAction (app/actions.ts), the EXACT
// SAME action the Reports Center's own CashFlowPanel.tsx calls (itself getCashLedger,
// lib/metrics.ts) — never a second cash-flow calculation. Cash In/Out/Net/Running Balance are
// plain sums over the already-fetched ledger rows for the chosen window, the same arithmetic the
// Reports Center's own table footer ("Cash at Hand" = last row's running balance) already relies
// on — not a new formula.
export default function DashboardCashFlowPanel({ tz }: { tz: string }) {
  const [win, setWin] = useState<Window>(7);
  const [currency, setCurrency] = useState<Currency>("USD");
  const [rows, setRows] = useState<Awaited<ReturnType<typeof getCashFlowChartDataAction>>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getCashFlowChartDataAction(daysAgo(win, tz), todayInZone(tz))
      .then((data) => { if (!cancelled) { setRows(data); setError(false); } })
      .catch((err) => {
        if (isNextRedirectError(err)) throw err;
        if (!cancelled) setError(true);
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [win, tz]);

  // Loading/error reset lives in the click handler, not the effect body, so no setState call runs
  // synchronously inside the effect itself (the effect only sets state from its async .then/.catch
  // callbacks) — avoids the cascading-render pattern React's own set-state-in-effect rule flags.
  function selectWindow(w: Window) {
    if (w === win) return;
    setLoading(true);
    setError(false);
    setWin(w);
  }

  const inKey = currency === "CDF" ? "inCdf" : "inUsd";
  const outKey = currency === "CDF" ? "outCdf" : "outUsd";
  const balKey = currency === "CDF" ? "balanceCdf" : "balanceUsd";
  const cashIn = rows.reduce((a, r) => a + r[inKey], 0);
  const cashOut = rows.reduce((a, r) => a + r[outKey], 0);
  const net = cashIn - cashOut;
  const runningBalance = rows.length > 0 ? rows[rows.length - 1][balKey] : 0;

  return (
    <div className="report-chart-card compact">
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6, flexWrap: "wrap" }}>
        <div className="report-section-title" style={{ margin: 0 }}><Icon name="coins" size={13} />Cash Flow</div>
        <div style={{ display: "flex", gap: 4, marginLeft: "auto" }}>
          {([7, 30, 90] as Window[]).map((w) => (
            <button key={w} type="button" className={`mini-btn ${win === w ? "active" : ""}`} onClick={() => selectWindow(w)}>{w}D</button>
          ))}
        </div>
        <div style={{ display: "flex", gap: 4 }}>
          {(["CDF", "USD"] as Currency[]).map((c) => (
            <button key={c} type="button" className={`mini-btn ${currency === c ? "active" : ""}`} onClick={() => setCurrency(c)}>{c}</button>
          ))}
        </div>
      </div>

      {error ? (
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 11.5 }}>No permission to view cash flow.</div>
      ) : loading ? (
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 11.5 }}>Loading…</div>
      ) : rows.length === 0 ? (
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 11.5, textAlign: "center", padding: "8px 0" }}>
          No cash activity for this period.
        </div>
      ) : (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10, flex: 1, alignContent: "center" }}>
          {[
            { label: "Cash In", value: cashIn, color: "var(--good)" },
            { label: "Cash Out", value: cashOut, color: "var(--crit)" },
            { label: "Net Cash Flow", value: net, color: net < 0 ? "var(--crit)" : "var(--good)" },
            { label: "Running Balance", value: runningBalance, color: runningBalance < 0 ? "var(--crit)" : "var(--text)" },
          ].map((s) => (
            <div key={s.label} style={{ minWidth: 0 }}>
              <div style={{ fontSize: 9, color: "var(--muted)", fontWeight: 600, textTransform: "uppercase", letterSpacing: ".02em" }}>{s.label}</div>
              <div className="num" style={{ fontSize: 14, fontWeight: 700, color: s.color }}>{amt(s.value)} <span className="unit">{currency}</span></div>
            </div>
          ))}
        </div>
      )}
      <Link href="/reports/operations?slug=cash&auto=1" className="mini-btn" style={{ marginTop: 8, alignSelf: "flex-start" }}>View Full Cash Flow →</Link>
    </div>
  );
}
