// HSTS policy (2026-09-24 production-readiness closure). Emitted by proxy.ts ONLY on a response
// whose request itself arrived over HTTPS (x-forwarded-proto from Render's TLS-terminating proxy,
// or the request URL's own scheme) — the same signal lib/session.ts already trusts to mark the
// session cookie Secure. A plain-HTTP deployment (the documented LAN setup, or local dev) never
// sees this header, so it cannot lock such a host into HTTPS; a browser that reached the app over
// HTTPS is told to keep doing so for a year. No `includeSubDomains` and no `preload`: neither the
// custom domain nor its subdomains could be verified from this repository, and preload is a
// one-way, registry-level commitment that must be a deliberate decision.
export const HSTS_MAX_AGE_SECONDS = 31536000; // one year

export function hstsHeaderValue(proto: string | null | undefined): string | null {
  return proto === "https" ? `max-age=${HSTS_MAX_AGE_SECONDS}` : null;
}
