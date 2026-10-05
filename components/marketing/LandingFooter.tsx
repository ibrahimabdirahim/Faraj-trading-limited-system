import Link from "next/link";

export default function LandingFooter() {
  const year = new Date().getFullYear(); // datetime-audit: reviewed — copyright year only, not a business date
  return (
    <footer className="lp-footer">
      <div className="lp-footer-inner">
        <div className="lp-footer-brand">
          <div className="lp-footer-title">FARAJ OS</div>
          <div className="lp-footer-sub">Business Management System</div>
          <div className="lp-footer-tag">Built for Faraj Trading Limited</div>
        </div>
        <nav className="lp-footer-links" aria-label="Footer">
          <a href="#home">Home</a>
          <a href="#features">Features</a>
          <a href="#modules">Modules</a>
          <a href="#about">About</a>
          <a href="#contact">Contact</a>
          {/* No standalone Privacy Policy/Terms pages exist yet — same "#" placeholder
              convention app/os/page.tsx's own footer already uses for these two links. */}
          <a href="#">Privacy Policy</a>
          <a href="#">Terms</a>
        </nav>
        <Link href="/os" className="lp-footer-signin">Sign In → /os</Link>
      </div>
      <div className="lp-footer-bottom">© {year} Faraj Trading Limited. All rights reserved.</div>
    </footer>
  );
}
