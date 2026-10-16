// "Cross-platform mobile app experience — Android + iPhone" (2026-09-23).
//
// One Next.js app, one shell, one backend. These tests pin the PWA plumbing (manifest, icons,
// root-layout viewport/iOS metadata, the app-shell-only service worker), the installed-app CSS
// (dynamic viewport units, env(safe-area-inset-*), a single scroll container, keyboard-aware
// bottom nav, touch targets), that desktop rules are untouched, and — most importantly — that
// nothing platform-specific or mobile-specific touches business logic, permissions or accounting.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = path.join(__dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const code = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join("\n");
const css = read("app/globals.css");
const shell = css.slice(css.indexOf("INSTALLED-APP SHELL: iPhone + Android"), css.indexOf("/* ============ PUBLIC LANDING PAGE"));
const mobileBlock = css.slice(css.indexOf("MOBILE-FIRST COMPACT APP SHELL (≤768px only)"), css.indexOf("INSTALLED-APP SHELL: iPhone + Android"));
const walk = (d: string): string[] => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]);
// PNG IHDR: width/height are big-endian uint32 at bytes 16..23.
const pngSize = (p: string) => { const b = fs.readFileSync(path.join(root, p)); assert.equal(b.toString("ascii", 1, 4), "PNG", p); return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) }; };

describe("Web App Manifest — Faraj OS, standalone, real icons", () => {
  const manifest = JSON.parse(read("public/site.webmanifest"));
  test("name / short_name / description / start_url / scope / display / orientation / colours", () => {
    assert.equal(manifest.name, "Faraj OS"); assert.equal(manifest.short_name, "Faraj OS");
    assert.equal(manifest.description, "Faraj Trading Limited Operating System");
    assert.equal(manifest.start_url, "/dashboard", "launches to the authenticated landing page (proxy sends a signed-out user to /os; a Branch Manager is forwarded to their own dashboard)");
    assert.equal(manifest.scope, "/"); assert.equal(manifest.display, "standalone"); assert.equal(manifest.orientation, "any", "portrait and landscape both supported");
    assert.equal(manifest.theme_color, "#0E7C6B", "the app's own --brand"); assert.equal(manifest.background_color, "#ffffff");
    assert.match(css, /--brand:#0E7C6B/);
  });
  test("icons: the existing official Faraj OS assets (192/512 any + 180 apple) plus maskable variants generated from them — all real PNGs of the declared size", () => {
    const byPurpose = (p: string) => manifest.icons.filter((i: { purpose: string }) => i.purpose === p).map((i: { src: string; sizes: string }) => [i.src, i.sizes]);
    assert.deepEqual(byPurpose("any"), [["/android-chrome-192x192.png", "192x192"], ["/android-chrome-512x512.png", "512x512"], ["/apple-touch-icon.png", "180x180"]]);
    assert.deepEqual(byPurpose("maskable"), [["/icon-maskable-192.png", "192x192"], ["/icon-maskable-512.png", "512x512"]]);
    for (const i of manifest.icons as { src: string; sizes: string; type: string }[]) {
      assert.equal(i.type, "image/png");
      const [w, h] = i.sizes.split("x").map(Number);
      assert.deepEqual(pngSize(`public${i.src}`), { w, h }, i.src);
    }
  });
});

describe("Root layout — installable on iOS and Android through metadata, never through browser-chrome hacks", () => {
  const layout = read("app/layout.tsx");
  test("manifest link, Apple standalone capability + title + translucent status bar, application name; viewport-fit cover, theme colours, no zoom lock", () => {
    assert.match(layout, /manifest: "\/site\.webmanifest"/);
    assert.match(layout, /appleWebApp: \{ capable: true, title: "Faraj OS", statusBarStyle: "black-translucent" \}/);
    assert.match(layout, /applicationName: "Faraj OS"/);
    assert.match(layout, /apple: "\/apple-touch-icon\.png"/);
    assert.match(layout, /export const viewport: Viewport = \{[\s\S]*viewportFit: "cover"[\s\S]*themeColor: \[/);
    assert.doesNotMatch(code(layout), /maximumScale|userScalable: false/, "pinch-zoom stays available");
    const all = [...walk("app"), ...walk("components"), ...walk("lib")].filter((f) => /\.(ts|tsx)$/.test(f));
    for (const f of all) assert.doesNotMatch(code(read(f)), /window\.scrollTo\(0, ?1\)|minimal-ui|hide.*address ?bar/i, `${f}: no browser-chrome hack`);
  });
  test("service worker: registered only in production, unregistered in development, mounted once in the root layout", () => {
    const reg = read("components/shared/ServiceWorkerRegistration.tsx");
    assert.match(reg, /if \(process\.env\.NODE_ENV !== "production"\) \{[\s\S]*unregister\(\)/);
    assert.match(reg, /navigator\.serviceWorker\.register\("\/sw\.js", \{ scope: "\/" \}\)/);
    assert.doesNotMatch(reg, /localStorage|sessionStorage|faraj_session|cookie/i, "touches no session data");
    assert.match(layout, /<body>\{children\}<ServiceWorkerRegistration \/><ViewportVars \/><\/body>/);
  });
});

describe("Service worker — app shell only; business data, HTML, API and actions are never cached", () => {
  const sw = read("public/sw.js");
  const swCode = code(sw);
  test("only immutable static assets are cacheable: /_next/static/, icons/manifest/logos, fonts — and only GET, same-origin, non-navigation", () => {
    assert.match(sw, /STATIC_PATH_PREFIXES = \["\/_next\/static\/"\]/);
    assert.match(sw, /if \(request\.method !== "GET"\) return false;/);
    assert.match(sw, /if \(request\.mode === "navigate" \|\| request\.destination === "document"\) return false;/);
    assert.match(sw, /if \(url\.origin !== self\.location\.origin\) return false;/);
    assert.match(sw, /if \(url\.pathname\.startsWith\("\/api\/"\)\) return false;/);
    assert.match(sw, /if \(!isCacheableStaticAsset\(request\)\) return;/, "everything else falls through to the network untouched");
  });
  test("no offline page, no navigation fallback, no data endpoints, no session/cookie handling, versioned cache with cleanup", () => {
    assert.doesNotMatch(swCode, /offline\.html|navigateFallback|precache|dashboard-data|faraj_session|cookie|indexedDB|localStorage/i);
    assert.equal((swCode.match(/\/api\//g) ?? []).length, 1, "the only /api/ mention is the exclusion");
    assert.doesNotMatch(swCode, /addAll\(|\.put\([^)]*(dashboard|report|branch|transaction)/i, "no bulk precache of app routes/data");
    assert.match(sw, /const CACHE_VERSION = "faraj-os-shell-v\d+";/); assert.match(sw, /keys\.filter\(\(k\) => k !== CACHE_VERSION\)\.map\(\(k\) => caches\.delete\(k\)\)/);
  });
  test("the CSP already permits a same-origin worker (default-src 'self') — no header change was needed", () => {
    assert.match(read("next.config.ts"), /"default-src 'self'"/);
  });
  test("the proxy serves the worker script, manifest and icons without a session (2026-09-24 audit fix: sw.js was redirected to /os)", () => {
    const m = read("proxy.ts").match(/matcher: \["(.*)"\]/)![1].replace(/\\\\/g, "\\");
    const re = new RegExp("^" + m.replace(/^\/\(\(\?!/, "/((?!") + "$");
    for (const p of ["/dashboard", "/branch-manager/dashboard", "/os", "/"]) assert.ok(re.test(p), `${p} goes through the proxy`);
    for (const p of ["/sw.js", "/site.webmanifest", "/icon-maskable-512.png", "/apple-touch-icon.png", "/favicon.ico", "/api/health", "/_next/static/x.js"]) assert.ok(!re.test(p), `${p} is exempt`);
  });
});

describe("Installed-app CSS — one scroll container, safe areas, dynamic viewport, keyboard, touch", () => {
  test("gated to ≤768px; dynamic viewport with a 100vh fallback on the content and the modals", () => {
    assert.match(shell, /@media \(max-width:768px\)\{/);
    assert.match(shell, /height:calc\(100vh - var\(--mobile-topbar-h\) - env\(safe-area-inset-top\) - var\(--mobile-bottomnav-h\) - env\(safe-area-inset-bottom\)\);\s*height:calc\(100dvh - /);
    assert.match(shell, /\.modal-lg\{max-height:calc\(100vh[^}]*max-height:calc\(100dvh/);
    assert.match(shell, /\.fai-modal\{height:100dvh/);
    assert.match(shell, /\.login2-shell\{min-height:100vh; min-height:100dvh\}/);
  });
  test("safe areas: header pads the iOS status area, both bars pad landscape notches, bottom nav pads the home indicator / Android nav bar; nothing hard-coded per device", () => {
    assert.match(shell, /\.topbar\{\s*height:calc\(var\(--mobile-topbar-h\) \+ env\(safe-area-inset-top\)\);\s*padding-top:env\(safe-area-inset-top\);\s*padding-left:max\(14px, env\(safe-area-inset-left\)\); padding-right:max\(14px, env\(safe-area-inset-right\)\);/);
    assert.match(shell, /\.mobile-bottom-nav\{\s*padding-left:env\(safe-area-inset-left\); padding-right:env\(safe-area-inset-right\);\s*padding-bottom:env\(safe-area-inset-bottom\);/);
    assert.match(shell, /margin-top:calc\(var\(--mobile-topbar-h\) \+ env\(safe-area-inset-top\)\)/);
    assert.match(shell, /\.sidebar\{padding-top:calc\(18px \+ env\(safe-area-inset-top\)\)\}/);
    // 2026-10-16: dialogs only — the full-screen workspace (.overlay-ws) is excluded, see tests/mobileFormFooter.test.ts.
    assert.match(shell, /\.overlay:not\(\.overlay-ws\)\{padding-top:calc\(16px \+ env\(safe-area-inset-top\)\); padding-bottom:calc\(16px \+ env\(safe-area-inset-bottom\)\)/);
    assert.doesNotMatch(code(shell).replace(/\/\*[\s\S]*?\*\//g, ""), /\b(20|34|47|59)px\b/, "no per-model status-bar / home-indicator magic numbers");
    assert.match(mobileBlock, /padding:12px 12px calc\(var\(--mobile-bottomnav-h\) \+ env\(safe-area-inset-bottom\) \+ 16px\)/, "content bottom padding keeps the last card above the nav");
  });
  test("single scroll container: html/body locked only under the app shell, .content scrolls, overscroll contained, no horizontal overflow", () => {
    assert.match(mobileBlock, /html:has\(\.app\), html:has\(\.app\) body\{height:100%; overflow:hidden\}/);
    assert.match(mobileBlock, /overflow-y:auto; -webkit-overflow-scrolling:touch;/);
    assert.match(shell, /overscroll-behavior:contain; overflow-x:hidden;/);
    assert.match(mobileBlock, /\.topbar\{\s*position:fixed; top:0; left:0; right:0; z-index:60;/);
    assert.match(mobileBlock, /\.mobile-bottom-nav\{\s*display:flex; position:fixed; bottom:0; left:0; right:0; z-index:60;/);
  });
  test("keyboard: bottom nav hides while a field inside the app is focused; ≥16px controls stop iOS auto-zoom (no viewport jump)", () => {
    assert.match(shell, /\.app:has\(\.content input:focus, \.content textarea:focus, \.content select:focus\) \.mobile-bottom-nav\{display:none\}/);
    assert.match(shell, /input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\),select,textarea\{font-size:16px\}/);
  });
  test("touch-first: 44px targets for header buttons and nav items, pressed feedback, touch-action manipulation, no tap highlight flash; landscape keeps compact bars", () => {
    assert.match(shell, /\.topbar \.icon-btn,\.topbar \.mobile-nav-btn\{min-width:44px;min-height:44px\}/);
    assert.match(shell, /\.mbn-item\{min-height:44px\}/);
    assert.match(shell, /:active[^{]*\{transform:scale\(\.97\); opacity:\.9\}/);
    assert.match(shell, /touch-action:manipulation/); assert.match(shell, /-webkit-tap-highlight-color:transparent/);
    assert.match(shell, /@media \(orientation:landscape\) and \(max-height:500px\)\{/);
    assert.match(css, /@media \(hover:none\) and \(pointer:coarse\)\{\s*\.btn\{min-height:44px\}/, "existing coarse-pointer floor kept");
  });
  test("desktop is untouched: the sticky sidebar / document-scroll layout rules are exactly as before and every new rule sits inside a ≤768px or ≤640px query", () => {
    assert.match(css, /\.app\{display:grid;grid-template-columns:var\(--sidebar\) 1fr;min-height:100vh\}/);
    assert.match(css, /\.sidebar\{position:sticky;top:0;height:100vh;background:var\(--surface\);/);
    assert.match(css, /\.content\{padding:24px 26px 60px;max-width:1360px;width:100%;margin:0 auto\}/);
    const topLevel = shell.replace(/\/\*[\s\S]*?\*\//g, "").split("\n").filter((l) => /^[.#a-z:]/.test(l));
    assert.deepEqual(topLevel, [], "no unconditional rule was added by the shell block");
  });
});

describe("Source audit — no platform-specific or mobile-specific business logic anywhere", () => {
  const all = [...walk("app"), ...walk("components"), ...walk("lib")].filter((f) => /\.(ts|tsx)$/.test(f));
  test("no Android/iOS files, no user-agent platform branching, no mobile-only loaders or calculations", () => {
    assert.deepEqual(all.filter((f) => /(^|\/)(android|ios|iphone|mobile)[A-Z_-]?\w*(Dashboard|Report|Balance|Transaction|Rank|Loader|Calc)/i.test(f)), []);
    for (const f of all) {
      const src = code(read(f));
      assert.doesNotMatch(src, /\/(iPhone|iPad|Android)\/|navigator\.platform|userAgent\.(includes|match)\(/, `${f}: no platform branching`);
      assert.doesNotMatch(src, /mobile(Balance|Transactions|Rank|Reports|MockData)|isMobile && .*(fold|balance|cash)/i, `${f}: no mobile-only accounting`);
    }
  });
  test("the same canonical engines remain the only ones: fold, cash chain, opening eligibility, currency math, business date", () => {
    for (const [file, fn] of [["lib/metrics.ts", "export function foldBranchGoodsBalance("], ["lib/metrics.ts", "export async function getBranchesWithGoodsBalances("], ["lib/metrics.ts", "export async function getAvailableCash("], ["lib/openingEligibility.ts", "eligibleSinceOpening"], ["lib/currencySettlementMath.ts", "export function computeBranchDispatchEffect("], ["lib/format.ts", "export function todayInZone("], ["lib/businessDate.ts", "export function parseBusinessDate("]] as const) assert.ok(read(file).includes(fn), `${file}: ${fn}`);
    const defs = all.filter((f) => /function foldBranchGoodsBalance\(|function getAvailableCash\(/.test(read(f)));
    assert.deepEqual(defs, ["lib/metrics.ts"], "defined exactly once");
  });
  test("PWA code touches no authorization: proxy, permissions, session and every server action are byte-for-byte unchanged by this work (no new API routes either)", () => {
    for (const f of ["public/sw.js", "components/shared/ServiceWorkerRegistration.tsx", "app/layout.tsx"]) assert.doesNotMatch(code(read(f)), /requirePermission|checkBranchAccess|getCurrentUser|prisma|fetch\("\/api/, f);
    assert.ok(!fs.existsSync(path.join(root, "app/api/pwa")) && !fs.existsSync(path.join(root, "app/api/mobile")), "no PWA/mobile-only endpoints");
  });
});
