import type { Metadata } from "next";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import LandingHeader from "@/components/marketing/LandingHeader";
import LandingFooter from "@/components/marketing/LandingFooter";
import DashboardMockup from "@/components/marketing/DashboardMockup";

// Public software landing page for https://farajtradingltd.com/ (2026-09-19 "Public Software
// Landing Page + Private Internal System"). This route is deliberately PUBLIC (see proxy.ts's
// PUBLIC_PATHS) and indexable — it exists to explain what Faraj OS is to a visitor who has never
// signed in, never to expose any real Faraj Trading data. Every number/name/figure on this page
// is fixed, invented DEMO content (see DashboardMockup.tsx's own comment) — this page makes no
// live database query of any kind. The actual application (dashboard, branches, inventory,
// suppliers, customers, finance, reports, etc.) is entirely unchanged and lives behind
// authentication at /os and beyond — this page only links to /os, never fetches or renders any
// of that data itself.
//
// Faraj OS remains ONE company (Faraj Trading Limited) with MULTIPLE branches — this page must
// never describe or imply multi-tenancy, company switching, subscription plans, or an external
// customer base. See this repo's own engineering constitution / recent instructions for the full
// "do not turn this into SaaS" constraint this page was built under.
export const metadata: Metadata = {
  title: "Faraj OS | Business Management System",
  description: "Faraj OS is the business management system built for Faraj Trading Limited to manage inventory, branches, sales, purchases, finance, settlements and reporting from one centralized platform.",
  // The public homepage should be indexable — explicitly true here (rather than just "absent")
  // so a future default change elsewhere in the app can never accidentally noindex it.
  robots: { index: true, follow: true },
};

const FEATURES: { icon: string; title: string; desc: string }[] = [
  { icon: "inventory", title: "Inventory Management", desc: "Track products, stock levels, goods received, goods dispatched and inventory movements." },
  { icon: "coins", title: "Sales Management", desc: "Record and monitor sales across Faraj Trading operations." },
  { icon: "truck", title: "Purchase Management", desc: "Track purchases, suppliers and goods received." },
  { icon: "branch", title: "Branch Management", desc: "Manage all Faraj Trading branches from one centralized system." },
  { icon: "users", title: "Customer Management", desc: "Manage customer information, transactions, balances and payments." },
  { icon: "building", title: "Supplier Management", desc: "Track supplier transactions, purchases, payments and outstanding balances." },
  { icon: "finance", title: "Finance", desc: "Manage payments, expenses, balances and financial activity." },
  { icon: "transfer", title: "Settlements", desc: "Manage branch settlements, goods settlements and payments." },
  { icon: "bars", title: "CDF & USD", desc: "Support Faraj Trading's multi-currency financial operations." },
  { icon: "chart", title: "Reports", desc: "Generate operational and financial reports." },
  { icon: "file", title: "Statements", desc: "View detailed branch, customer and supplier statements." },
  { icon: "history", title: "Audit Logs", desc: "Track important system activities and changes." },
];

const MODULES = [
  "Dashboard", "Branches", "Inventory", "Sales", "Purchases", "Customers",
  "Suppliers", "Payments", "Expenses", "Settlements", "Reports", "Statements", "Audit Logs",
];

const REPORTS = [
  "Branch Statement", "Customer Statement", "Supplier Statement", "Sales Report",
  "Purchase Report", "Expense Report", "Settlement Report", "Inventory Report",
  "Financial Summary", "Audit Log",
];

const SECURITY_ITEMS: { icon: string; label: string }[] = [
  { icon: "lock", label: "Secure authentication" },
  { icon: "shield", label: "Role-based access" },
  { icon: "branch", label: "Branch permissions" },
  { icon: "key", label: "Protected APIs" },
  { icon: "history", label: "Audit logs" },
  { icon: "checkCircle", label: "Secure database access" },
];

const ROLES = ["Administrator", "Finance", "Management", "Branch Manager", "Branch Staff"];

export default function LandingPage() {
  return (
    <div className="lp-root">
      <LandingHeader />

      {/* ===== HERO ===== */}
      <section className="lp-hero" id="home">
        <div className="lp-hero-inner">
          <div className="lp-hero-copy">
            <div className="lp-hero-label">FARAJ TRADING LIMITED</div>
            <h1 className="lp-hero-title">Manage Your Business.<br />All in One Place.</h1>
            <div className="lp-hero-product">
              <span>Faraj OS</span> — the centralized operating system for Faraj Trading Limited.
            </div>
            <p className="lp-hero-desc">
              Manage inventory, branches, sales, purchases, payments, settlements, expenses and
              financial reports from one integrated system.
            </p>
            <div className="lp-hero-actions">
              <a href="#features" className="btn btn-primary lp-btn-lg">Explore Features</a>
              <Link href="/os" className="btn lp-btn-lg">Sign In to Faraj OS</Link>
            </div>
          </div>
          <div className="lp-hero-visual">
            <DashboardMockup />
          </div>
        </div>
      </section>

      {/* ===== FEATURES ===== */}
      <section className="lp-section" id="features">
        <div className="lp-section-inner">
          <div className="lp-section-head">
            <div className="lp-eyebrow">Features</div>
            <h2 className="lp-h2">Everything Faraj Trading Needs to Run Its Operations</h2>
          </div>
          <div className="lp-features-grid">
            {FEATURES.map((f) => (
              <div className="lp-feature-card" key={f.title}>
                <div className="lp-feature-ico"><Icon name={f.icon} size={20} /></div>
                <div className="lp-feature-title">{f.title}</div>
                <div className="lp-feature-desc">{f.desc}</div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ===== MODULES ===== */}
      <section className="lp-section lp-section-tint" id="modules">
        <div className="lp-section-inner">
          <div className="lp-section-head">
            <div className="lp-eyebrow">Modules</div>
            <h2 className="lp-h2">One Platform, Every Module Faraj Trading Uses</h2>
          </div>
          <div className="lp-modules-grid">
            {MODULES.map((m) => (
              <Link href="/os" className="lp-module-chip" key={m}>{m}</Link>
            ))}
          </div>
        </div>
      </section>

      {/* ===== MULTI-BRANCH ===== */}
      <section className="lp-section" id="about">
        <div className="lp-section-inner lp-branch-layout">
          <div>
            <div className="lp-eyebrow">One Company. Every Branch.</div>
            <h2 className="lp-h2">One System. Every Faraj Trading Branch.</h2>
            <p className="lp-lead">
              Faraj OS gives Faraj Trading Limited centralized visibility across every branch
              while maintaining branch-level access and permissions — one company, operating
              across multiple branches from a single platform.
            </p>
          </div>
          <div className="lp-branch-tree" aria-hidden="true">
            <div className="lp-tree-root">Faraj Trading Limited</div>
            <div className="lp-tree-branches">
              {["Branch", "Branch", "Branch", "Branch", "Branch"].map((b, i) => (
                <div className="lp-tree-node" key={i}>{b}</div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ===== FINANCE ===== */}
      <section className="lp-section lp-section-tint">
        <div className="lp-section-inner">
          <div className="lp-section-head">
            <div className="lp-eyebrow">Finance</div>
            <h2 className="lp-h2">Financial Visibility</h2>
            <p className="lp-lead lp-lead-center">
              Track sales, purchases, payments, expenses, outstanding balances, branch balances
              and settlements — in both CDF and USD.
            </p>
          </div>
          <div className="lp-finance-grid">
            {[
              { label: "Sales", icon: "coins" }, { label: "Purchases", icon: "truck" },
              { label: "Payments", icon: "transfer" }, { label: "Expenses", icon: "finance" },
              { label: "Outstanding Balances", icon: "chart" }, { label: "Branch Balances", icon: "branch" },
              { label: "Settlements", icon: "checkCircle" }, { label: "CDF & USD", icon: "bars" },
            ].map((f) => (
              <div className="lp-finance-card" key={f.label}>
                <Icon name={f.icon} size={18} />
                <span>{f.label}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ===== REPORTING ===== */}
      <section className="lp-section" id="reports">
        <div className="lp-section-inner">
          <div className="lp-section-head">
            <div className="lp-eyebrow">Reporting</div>
            <h2 className="lp-h2">Powerful Business Reporting</h2>
          </div>
          <div className="lp-reports-grid">
            {REPORTS.map((r) => (
              <div className="lp-report-card" key={r}>
                <Icon name="file" size={16} />
                <span>{r}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ===== SECURITY ===== */}
      <section className="lp-section lp-section-tint">
        <div className="lp-section-inner">
          <div className="lp-section-head">
            <div className="lp-eyebrow">Security</div>
            <h2 className="lp-h2">Built for Controlled Business Access</h2>
          </div>
          <div className="lp-security-grid">
            {SECURITY_ITEMS.map((s) => (
              <div className="lp-security-item" key={s.label}>
                <Icon name={s.icon} size={18} />
                <span>{s.label}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ===== USER ACCESS ===== */}
      <section className="lp-section">
        <div className="lp-section-inner lp-branch-layout">
          <div className="lp-branch-tree" aria-hidden="true">
            <div className="lp-tree-root">Faraj Trading Limited</div>
            <div className="lp-tree-branches">
              {ROLES.map((r) => (
                <div className="lp-tree-node" key={r}>{r}</div>
              ))}
            </div>
          </div>
          <div>
            <div className="lp-eyebrow">User Access</div>
            <h2 className="lp-h2">Role-Based Access for Every Team</h2>
            <p className="lp-lead">
              Every Faraj OS user belongs to Faraj Trading Limited and receives permissions based
              on their existing role — Administrator, Finance, Management, Branch Manager or
              Branch Staff — never a separate company-level account.
            </p>
          </div>
        </div>
      </section>

      {/* ===== FINAL CTA ===== */}
      <section className="lp-cta" id="contact">
        <div className="lp-cta-inner">
          <h2>Faraj OS — Built specifically for Faraj Trading Limited.</h2>
          <div className="lp-hero-actions">
            <Link href="/os" className="btn btn-primary lp-btn-lg">Sign In to Faraj OS</Link>
          </div>
        </div>
      </section>

      <LandingFooter />
    </div>
  );
}
