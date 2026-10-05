import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { redirect } from "next/navigation";
import { getCurrentUser, isDatabaseConnectionError } from "@/lib/session";
import Icon from "@/components/shared/Icon";
import LoginForm from "./LoginForm";
import pkg from "../../package.json";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });

// 2026-09-19 "Public Software Landing Page + Private Internal System" — reachable without a
// session (see proxy.ts's PUBLIC_PATHS), but never a search-result page, same convention as any
// other login page.
export const metadata: Metadata = { title: "Sign In — Faraj OS", robots: { index: false, follow: false } };

const FEATURES = [
  { icon: "inventory", label: "Inventory Management" },
  { icon: "coins", label: "Sales & Finance" },
  { icon: "chart", label: "Reports & Analytics" },
] as const;

const REASON_NOTICES: Record<string, string> = {
  expired: "Your session has expired. Please log in again.",
  idle: "You were signed out due to inactivity. Please log in again.",
};

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  try {
    const user = await getCurrentUser();
    if (user) redirect("/dashboard");
  } catch (err) {
    // If the database is unreachable, there's no way to know if there's a valid session —
    // fall through and show the login form anyway. It's the one page that must always be
    // reachable; the login attempt itself fails gracefully (see ./actions.ts) if the
    // database is still down.
    if (!isDatabaseConnectionError(err)) throw err;
  }
  const year = new Date().getFullYear(); // datetime-audit: reviewed — copyright year only, not a business date
  const sp = await searchParams;
  const reason = typeof sp.reason === "string" ? sp.reason : undefined;
  const notice = reason ? REASON_NOTICES[reason] : undefined;

  return (
    <div className={`login2-shell ${inter.variable}`}>
      <div className="login2-left">
        <div className="login2-left-inner">
          <div className="login2-card">
            <h1 className="login2-welcome">Welcome Back</h1>
            <p className="login2-welcome-sub">Sign in to continue to Faraj OS</p>
            <LoginForm notice={notice} />
          </div>

          <footer className="login2-footer">
            <div>© {year} Faraj Trading Limited</div>
            <div>Business Operating System · Version {pkg.version}</div>
            <div className="login2-footer-links">
              <a href="#">Privacy Policy</a><span aria-hidden>·</span>
              <a href="#">Terms</a><span aria-hidden>·</span>
              <a href="#">Support</a>
            </div>
          </footer>
        </div>
      </div>

      <div className="login2-right" aria-hidden>
        <div className="login2-right-watermark" />
        <div className="login2-right-content">
          <div className="login2-hero-icon">
            <img src="/faraj-logo-icon.png" alt="" loading="lazy" />
          </div>
          <h2>Faraj Trading Limited</h2>
          <p className="login2-hero-sub">Business Operating System</p>
          <p className="login2-hero-desc">
            Manage all your branches, inventory, finance and reports from one secure platform.
          </p>
          <div className="login2-hero-cards">
            {FEATURES.map((f) => (
              <div className="login2-hero-card" key={f.label}>
                <span className="login2-hero-card-ico"><Icon name={f.icon} size={20} /></span>
                {f.label}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
