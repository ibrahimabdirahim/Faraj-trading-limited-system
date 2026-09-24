import type { NextConfig } from "next";

// If you open the dev server from another device (e.g. your phone at
// http://192.168.1.42:3000), Next.js blocks its client JavaScript on that
// non-localhost origin and buttons/wizards stop working. List those exact
// origins here — set DEV_ORIGINS in .env, comma-separated, e.g.
//   DEV_ORIGINS=192.168.1.42,my-mac.local
// Opening the app at http://localhost:3000 never needs this.
//
// The SAME list also feeds serverActions.allowedOrigins below — a port-forwarding tunnel (VS
// Code/Codespaces devtunnels, ngrok, etc.) sitting in front of this server rewrites the request's
// Host to its own public hostname before Next.js ever sees it, so Next's built-in Server Actions
// CSRF check ("x-forwarded-host header ... does not match origin header") rejects every form
// submit/server action with "Invalid Server Actions request" even though the request is
// legitimate — the browser really is on that tunnel's origin. Add the tunnel's hostname (a
// wildcard like *.devtunnels.ms works for VS Code's auto-generated subdomains, which change per
// session) to DEV_ORIGINS to fix that, e.g.:
//   DEV_ORIGINS=192.168.1.42,my-mac.local,*.devtunnels.ms
const devOrigins = (process.env.DEV_ORIGINS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// Applies to every response (pages, API routes, static assets alike) — proxy.ts's matcher
// deliberately excludes /api and static assets for its auth-redirect logic, but security headers
// should cover all of them, so this is done here instead of layering more onto that matcher.
//
// script-src/style-src keep 'unsafe-inline': this app has no external scripts/styles/fonts (self
// is enough for everything real), but Next.js's own RSC-hydration inline <script> tags and this
// app's inline theme-toggle script (app/layout.tsx) both require it — a nonce-based CSP would
// remove that need but requires wiring a nonce through proxy.ts and every layout, which isn't
// safely verifiable without a browser in this environment, so this is the pragmatic tradeoff.
// No unconditional HSTS here: this app is documented (lib/session.ts) as also deployed over
// plain HTTP with no TLS termination in front of it on a LAN. HSTS is instead added per response
// by proxy.ts, only when that request arrived over HTTPS (lib/securityHeaders.ts).
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const SECURITY_HEADERS = [
  { key: "Content-Security-Policy", value: CSP },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  // microphone=(self) — Faraj AI's voice input needs it; everything else stays fully disabled.
  // This header is a hard, page-level policy that overrides the browser's own permission prompt
  // entirely: with microphone=() (the previous value), the browser refuses getUserMedia/
  // SpeechRecognition with NotAllowedError unconditionally, before the user is ever asked —
  // regardless of any Chrome site setting or OS-level mic permission granted. That's the actual
  // root cause behind "permission denied" persisting even after every user-facing permission was
  // confirmed allowed; this header simply never let the request reach the permission system.
  { key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=(), payment=(), usb=()" },
];

const nextConfig: NextConfig = {
  ...(devOrigins.length ? { allowedDevOrigins: devOrigins } : {}),
  experimental: {
    ...(devOrigins.length ? { serverActions: { allowedOrigins: devOrigins } } : {}),
    // Next.js 15+ defaults the client-side Router Cache's `dynamic` staleTime to 0 — every
    // single Link click/router.push, even to a page the user just visited, re-fetches the whole
    // RSC payload from scratch (re-running app/(app)/layout.tsx's own data fetching every time,
    // on top of the destination page's own). 30s means clicking Dashboard -> Suppliers -> back to
    // Dashboard within half a minute reuses the already-fetched payload instead of a full
    // server round-trip (2026-09-16 "Live Interaction & Performance Optimization"). This is
    // PURELY a client-side, per-browser-tab, same-session cache — it replays data this exact
    // user's own request already fetched and was already authorized to see; it never serves one
    // user's data to another, and it's a completely separate mechanism from proxy.ts's
    // `Cache-Control: no-store` response header (which governs the browser's HTTP/bfcache layer
    // for the post-logout-Back-button security concern documented there — untouched by this).
    // 30s is short enough that a permission change or new data is never stale for long once the
    // user starts navigating again; every mutation (server actions) still calls revalidatePath
    // as before, which invalidates this cache immediately regardless of staleTime.
    staleTimes: { dynamic: 30 },
  },
  async headers() {
    return [{ source: "/(.*)", headers: SECURITY_HEADERS }];
  },
};

export default nextConfig;
