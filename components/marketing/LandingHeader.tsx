import Link from "next/link";
import LandingMobileNav from "./LandingMobileNav";

const NAV_LINKS = [
  { href: "#home", label: "Home" },
  { href: "#features", label: "Features" },
  { href: "#modules", label: "Modules" },
  { href: "#about", label: "About" },
  { href: "#contact", label: "Contact" },
];

// Public marketing header. The mobile drawer reuses this app's own checkbox-driven pattern (see
// app/(app)/layout.tsx's #mobile-nav): a plain checkbox + CSS shows/hides it. The checkbox, backdrop
// and panel are SIBLINGS of <header>, not children — the header's backdrop-filter would otherwise
// become the containing block of the position:fixed drawer (see .lp-mnav-panel in globals.css).
export default function LandingHeader() {
  return (
    <>
      <input type="checkbox" id="lp-mnav" className="lp-mnav-check" aria-hidden="true" tabIndex={-1} />
      <header className="lp-header">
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
      </header>
      <label htmlFor="lp-mnav" className="lp-mnav-backdrop" aria-hidden="true" />
      <div className="lp-mnav-panel">
        <label htmlFor="lp-mnav" className="lp-mnav-close" aria-label="Close menu">×</label>
        <LandingMobileNav links={NAV_LINKS} />
        <Link href="/os" className="btn btn-primary">Sign In</Link>
      </div>
    </>
  );
}
