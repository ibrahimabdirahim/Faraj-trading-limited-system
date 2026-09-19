import Link from "next/link";

const NAV_LINKS = [
  { href: "#home", label: "Home" },
  { href: "#features", label: "Features" },
  { href: "#modules", label: "Modules" },
  { href: "#about", label: "About" },
  { href: "#contact", label: "Contact" },
];

// Public marketing header — no client JS at all. The mobile drawer reuses this app's own
// checkbox-driven pattern (see app/(app)/layout.tsx's #mobile-nav) rather than a "use client"
// component with useState, since a plain checkbox + CSS is enough for a show/hide toggle.
export default function LandingHeader() {
  return (
    <header className="lp-header">
      <input type="checkbox" id="lp-mnav" className="lp-mnav-check" aria-hidden="true" />
      <div className="lp-header-inner">
        <Link href="/#home" className="lp-brand">
          <img src="/faraj-logo-icon.png" alt="" width={30} height={30} className="lp-brand-mark" />
          <span className="lp-brand-text">FARAJ&nbsp;OS</span>
        </Link>
        <nav className="lp-nav" aria-label="Primary">
          {NAV_LINKS.map((l) => (
            <a key={l.href} href={l.href}>{l.label}</a>
          ))}
        </nav>
        <div className="lp-header-actions">
          <Link href="/os" className="btn btn-primary lp-signin-btn">Sign In</Link>
          <label htmlFor="lp-mnav" className="lp-mnav-toggle" aria-label="Open menu">
            <span /><span /><span />
          </label>
        </div>
      </div>
      <label htmlFor="lp-mnav" className="lp-mnav-backdrop" aria-hidden="true" />
      <div className="lp-mnav-panel">
        <nav aria-label="Mobile">
          {NAV_LINKS.map((l) => (
            <a key={l.href} href={l.href}>{l.label}</a>
          ))}
        </nav>
        <Link href="/os" className="btn btn-primary">Sign In</Link>
      </div>
    </header>
  );
}
