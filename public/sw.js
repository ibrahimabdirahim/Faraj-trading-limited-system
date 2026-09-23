/* Faraj OS app-shell service worker (2026-09-23 "Cross-platform mobile app experience").
 *
 * Scope of what this file does — deliberately tiny:
 *   - caches ONLY immutable, non-sensitive static assets: Next's hashed /_next/static/ bundles,
 *     the icons/manifest/logo images under /, and self-hosted fonts;
 *   - everything else is NOT handled at all: navigations (HTML), /api/*, Server Actions (POST),
 *     print pages, and every dynamic request go straight to the network exactly as if no service
 *     worker existed. No balance, transaction, report, customer, supplier, session or any other
 *     business data is ever read from or written to the Cache API here.
 * It exists so an installed Faraj OS (Android / iOS Home Screen) launches with a warm shell; the
 * server stays the only source of truth. Bump CACHE_VERSION to drop old asset caches.
 */
const CACHE_VERSION = "faraj-os-shell-v1";
const STATIC_PATH_PREFIXES = ["/_next/static/"];
const STATIC_FILE_PATTERN = /^\/(favicon\.ico|icon\.png|icon-maskable-\d+\.png|android-chrome-\d+x\d+\.png|apple-touch-icon\.png|faraj-logo-[a-z]+\.png|site\.webmanifest)$/;
const FONT_PATTERN = /\.(woff2?|ttf|otf)$/;

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

function isCacheableStaticAsset(request) {
  if (request.method !== "GET") return false;
  if (request.mode === "navigate" || request.destination === "document") return false;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  if (url.pathname.startsWith("/api/")) return false;
  if (STATIC_PATH_PREFIXES.some((p) => url.pathname.startsWith(p))) return true;
  if (STATIC_FILE_PATTERN.test(url.pathname)) return true;
  if (FONT_PATTERN.test(url.pathname)) return true;
  return false;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  // Not a static asset → do nothing: the browser performs the request normally (network only).
  if (!isCacheableStaticAsset(request)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_VERSION);
    const cached = await cache.match(request);
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok && (response.type === "basic" || response.type === "default")) cache.put(request, response.clone());
    return response;
  })());
});
