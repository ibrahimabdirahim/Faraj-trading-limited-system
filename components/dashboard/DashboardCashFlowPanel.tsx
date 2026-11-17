"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import { getCashFlowChartDataAction } from "@/app/actions";
import { fmt, todayInZone, localDateOffset } from "@/lib/format";
import { isNextRedirectError } from "@/lib/nextRedirect";
import { CASH_POSITION_LABEL } from "@/lib/cashWindow";

// "current" = THE canonical cash window (from the Opening Cash Balance's effective date through
// today — the exact window the Available Cash card reads), resolved server-side and passed in as
// currentFrom/currentTo (2026-09-25 "Dashboard / Cash Flow date parity"). The rolling 7/30/90/YTD
// choices are explicit, user-selected periods, never the default.
type Window = "current" | 7 | 30 | 90 | "ytd";
type Currency = "CDF" | "USD";

function amt(n: number): string {
  return n < 0 ? `-${fmt(Math.abs(n))}` : fmt(n);
}

// Start-of-current-business-year, "YYYY-MM-DD" — same string-slice technique todayInZone(tz)
// itself already returns, just truncated to the year (never a second "what year is it" concept;
// todayInZone is still the one source for "what day is it in the configured business timezone").
function startOfYear(tz: string): string {
  return `${todayInZone(tz).slice(0, 4)}-01-01`;
}

// Client-side, view-only aggregation of the SAME already-fetched ledger rows the 4 stat totals
// below already sum — never a second Cash Flow calculation, just grouped by day for the mobile
// mini-chart (§8). Each bar's height is that day's net (in - out) in the currently selected
// currency; a day with no ledger rows simply doesn't appear (never a fabricated zero-value day
// standing in for missing data).
function dailyNet(rows: { date: string; inCdf: number; outCdf: number; inUsd: number; outUsd: number }[], currency: Currency): { date: string; net: number }[] {
  const inKey = currency === "CDF" ? "inCdf" : "inUsd";
  const outKey = currency === "CDF" ? "outCdf" : "outUsd";
  const byDate = new Map<string, number>();
  for (const r of rows) byDate.set(r.date, (byDate.get(r.date) ?? 0) + (r[inKey] - r[outKey]));
  return [...byDate.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, net]) => ({ date, net }));
}

// Dashboard "Cash Flow" panel (§4) — replaces the old "Branch Cash Collection" bar chart in the
// same DashboardCharts grid slot. Reads getCashFlowChartDataAction (app/actions.ts), the EXACT
// SAME action the Reports Center's own CashFlowPanel.tsx calls (itself getCashLedger,
// lib/metrics.ts) — never a second cash-flow calculation. Cash In/Out/Net/Running Balance are
// plain sums over the already-fetched ledger rows for the chosen window, the same arithmetic the
// Reports Center's own table footer ("Cash at Hand" = last row's running balance) already relies
// on — not a new formula.
const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// "2026-11-11" → "Nov 11" (the string is already a business date — never parsed through Date).
const shortDay = (ymd: string): string => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd); return m ? `${MONTHS_SHORT[Number(m[2]) - 1] ?? ""} ${Number(m[3])}` : ymd; };

export default function DashboardCashFlowPanel({ tz, currentFrom, currentTo, currentLabel }: { tz: string; currentFrom: string; currentTo: string; currentLabel: string }) {
  const [win, setWin] = useState<Window>("current");
  const [currency, setCurrency] = useState<Currency>("USD");
  const [rows, setRows] = useState<Awaited<ReturnType<typeof getCashFlowChartDataAction>>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const from = win === "current" ? currentFrom : win === "ytd" ? startOfYear(tz) : localDateOffset(tz, win);
    const to = win === "current" ? currentTo : todayInZone(tz);
    getCashFlowChartDataAction(from, to)
      .then((data) => { if (!cancelled) { setRows(data); setError(false); } })
      .catch((err) => {
        if (isNextRedirectError(err)) throw err;
        if (!cancelled) setError(true);
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [win, tz, currentFrom, currentTo]);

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
  const byDay = dailyNet(rows, currency);
  const isCurrent = win === "current";
  const maxAbs = Math.max(1, ...byDay.map((d) => Math.abs(d.net)));

  return (
    <div className="report-chart-card compact">
      {/* Mobile-only prominent headline (§8) — hidden on desktop (.dash-cashflow-headline,
          app/globals.css); the compact 4-stat grid below is unchanged and still renders on both. */}
      <div className="dash-cashflow-headline">
        <div className="dash-cashflow-headline-label">Cash Flow</div>
        <div className="num" style={{ fontSize: 26, fontWeight: 800, color: net < 0 ? "var(--crit)" : "var(--text)" }}>
          {amt(net)} <span className="unit" style={{ fontSize: 14 }}>{currency}</span>
        </div>
        <div className="dash-cashflow-headline-sub">Net Cash Flow ({currency})</div>
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 2, flexWrap: "wrap" }}>
        <div className="report-section-title dash-cashflow-title" style={{ margin: 0 }}><Icon name="coins" size={13} />Cash Flow</div>
        <div style={{ display: "flex", gap: 4, marginLeft: "auto" }}>
          {(["current", 7, 30, 90, "ytd"] as Window[]).map((w) => (
            <button key={w} type="button" className={`mini-btn ${win === w ? "active" : ""}`} onClick={() => selectWindow(w)} title={w === "current" ? `${CASH_POSITION_LABEL} ${currentLabel}` : undefined}>{w === "current" ? "Current" : w === "ytd" ? "YTD" : `${w}D`}</button>
          ))}
        </div>
        <div style={{ display: "flex", gap: 4 }}>
          {(["CDF", "USD"] as Currency[]).map((c) => (
            <button key={c} type="button" className={`mini-btn ${currency === c ? "active" : ""}`} onClick={() => setCurrency(c)}>{c}</button>
          ))}
        </div>
      </div>

      <div className="dash-cashflow-window" style={{ fontSize: 10, color: "var(--muted)", marginBottom: 6 }}>
        {isCurrent ? `${CASH_POSITION_LABEL} ${currentLabel}` : win === "ytd" ? "Year to date (custom period)" : `Last ${win} days (custom period)`}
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
        <>
          {/* Mobile-only compact chart (§8) — bars colored by sign (good=net inflow day,
              crit=net outflow day), scaled against this window's own largest single-day
              magnitude. Hidden on desktop (.dash-cashflow-chart, app/globals.css). */}
          <div className="dash-cashflow-chart" aria-hidden="true">
            {byDay.map((d, i) => (
              <div key={d.date} className="dash-cashflow-bar-col">
                <div className="dash-cashflow-bar-slot">
                  <div
                    className="dash-cashflow-bar"
                    style={{ height: `${Math.max(4, (Math.abs(d.net) / maxAbs) * 100)}%`, background: d.net < 0 ? "var(--crit)" : "var(--good)" }}
                    title={`${d.date}: ${amt(d.net)} ${currency}`}
                  />
                </div>
                {/* Axis label (desktop chart, 2026-11-17 redesign): "Nov 11" from the business-date string — plain text, no Date parsing; thinned out on long windows. */}
                <span className="dash-cashflow-bar-label">{i % Math.max(1, Math.ceil(byDay.length / 8)) === 0 ? shortDay(d.date) : ""}</span>
              </div>
            ))}
          </div>
          <div className="cf-stats">
            {[
              { label: "Cash In", value: cashIn, color: "var(--good)" },
              { label: "Cash Out", value: cashOut, color: "var(--crit)" },
              { label: "Net Cash Flow", value: net, color: net < 0 ? "var(--crit)" : "var(--good)" },
              // In the canonical window the closing running balance IS Available Cash (same ledger,
              // same window as the card above). A rolling period's closing figure is that period's
              // own net (a windowed ledger starts at 0) and is never called a cash position.
              { label: isCurrent ? CASH_POSITION_LABEL : "Period Closing (not Available Cash)", value: runningBalance, color: runningBalance < 0 ? "var(--crit)" : "var(--text)" },
            ].map((s) => (
              <div key={s.label} className="cf-stat">
                <div className="cf-stat-label">{s.label}</div>
                <div className="num cf-stat-val" style={{ color: s.color }}>{amt(s.value)} <span className="unit">{currency}</span></div>
              </div>
            ))}
          </div>
        </>
      )}
      <Link href="/reports/operations?slug=cash&auto=1" className="mini-btn" style={{ marginTop: 8, alignSelf: "flex-start" }}>View Full Cash Flow →</Link>
    </div>
  );
}
