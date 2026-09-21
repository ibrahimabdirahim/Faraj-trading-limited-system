"use client";

// The mobile drawer's own links. The drawer itself is still the CSS-only checkbox toggle (see
// LandingHeader); this exists for the one thing CSS can't do — closing the drawer when a link is
// tapped, so the page isn't left covered by an open menu after it has scrolled to the section.
export default function LandingMobileNav({ links }: { links: { href: string; label: string }[] }) {
  const close = () => {
    const box = document.getElementById("lp-mnav") as HTMLInputElement | null;
    if (box) box.checked = false;
  };
  return (
    <nav aria-label="Mobile">
      {links.map((l) => (
        <a key={l.href} href={l.href} onClick={close}>{l.label}</a>
      ))}
    </nav>
  );
}
