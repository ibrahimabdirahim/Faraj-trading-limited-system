// A static, non-interactive visual preview of the Faraj OS dashboard for the public marketing
// page. Every figure below is fixed DEMO data, invented for this mockup only — never a live
// query, never real Faraj Trading financial data (see this page's own top-level comment in
// app/page.tsx for why that boundary matters here).
const KPIS = [
  { label: "Revenue (USD)", value: "$48,250", sub: "This month", tone: "brand" },
  { label: "Sales", value: "312", sub: "Transactions", tone: "info" },
  { label: "Purchases", value: "$21,400", sub: "This month", tone: "cdf" },
  { label: "Expenses", value: "$6,180", sub: "This month", tone: "warn" },
  { label: "Outstanding Balances", value: "$9,720", sub: "Across branches", tone: "crit" },
  { label: "Inventory Value", value: "$63,900", sub: "Central Stock", tone: "good" },
  { label: "Best Branch", value: "Branch C", sub: "Top performer", tone: "info" },
  { label: "Branches Reporting", value: "5 / 5", sub: "Today", tone: "brand" },
];

const BARS = [
  { label: "Mon", v: 38 }, { label: "Tue", v: 52 }, { label: "Wed", v: 44 },
  { label: "Thu", v: 66 }, { label: "Fri", v: 58 }, { label: "Sat", v: 74 }, { label: "Sun", v: 41 },
];

const TRANSACTIONS = [
  { desc: "Goods Received — Branch A", amount: "82,000 CDF", tone: "cdf" },
  { desc: "Customer Payment — Branch C", amount: "$1,250", tone: "usd" },
  { desc: "Supplier Payment", amount: "$3,400", tone: "usd" },
  { desc: "Branch Settlement — Branch B", amount: "56,500 CDF", tone: "cdf" },
];

export default function DashboardMockup() {
  return (
    <div className="lp-mockup" aria-hidden="true">
      <div className="lp-mockup-topbar">
        <div className="lp-mockup-dots"><span /><span /><span /></div>
        <div className="lp-mockup-title">Faraj OS — Dashboard</div>
      </div>
      <div className="lp-mockup-body">
        <div className="lp-mockup-rail">
          <div className="lp-mockup-rail-item active" />
          <div className="lp-mockup-rail-item" />
          <div className="lp-mockup-rail-item" />
          <div className="lp-mockup-rail-item" />
          <div className="lp-mockup-rail-item" />
          <div className="lp-mockup-rail-item" />
        </div>
        <div className="lp-mockup-main">
          <div className="lp-mockup-kpis">
            {KPIS.map((k) => (
              <div className="lp-mockup-kpi" key={k.label} data-tone={k.tone}>
                <div className="lp-mockup-kpi-label">{k.label}</div>
                <div className="lp-mockup-kpi-value">{k.value}</div>
                <div className="lp-mockup-kpi-sub">{k.sub}</div>
              </div>
            ))}
          </div>
          <div className="lp-mockup-lower">
            <div className="lp-mockup-chart">
              <div className="lp-mockup-chart-title">Weekly Revenue — CDF &amp; USD</div>
              <div className="lp-mockup-bars">
                {BARS.map((b) => (
                  <div className="lp-mockup-bar-col" key={b.label}>
                    <div className="lp-mockup-bar" style={{ height: `${b.v}%` }} />
                    <span>{b.label}</span>
                  </div>
                ))}
              </div>
            </div>
            <div className="lp-mockup-tx">
              <div className="lp-mockup-chart-title">Recent Transactions</div>
              <ul>
                {TRANSACTIONS.map((t) => (
                  <li key={t.desc}>
                    <span>{t.desc}</span>
                    <b data-tone={t.tone}>{t.amount}</b>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
