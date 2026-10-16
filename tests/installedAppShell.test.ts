// 2026-10-16 "Optimize the installed Faraj OS app (Android / iOS)". The phone shell (fixed topbar,
// scrolling .content, fixed bottom nav, dvh + safe-area sizing, workspace footers) was already in
// place — tests/pwaMobileShell.test.ts and tests/mobileFormFooter.test.ts pin it. The installed-app
// audit found three things that still escaped it at 390px, plus two behaviours that only differ
// when launched from the home screen. This file pins those, and the manifest/metadata that make
// the app installable at all.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const css = read("app/globals.css").replace(/\/\*[\s\S]*?\*\//g, "");
const phone = css.slice(css.indexOf("INSTALLED-APP SHELL") >= 0 ? css.indexOf("INSTALLED-APP SHELL") : 0);

describe("installable: manifest + metadata", () => {
  test("manifest: standalone display, start in the app, maskable + any icons, theme colour; layout: apple web app capable, translucent status bar, viewport-fit cover, service worker registered", () => {
    const m = JSON.parse(read("public/site.webmanifest"));
    assert.equal(m.display, "standalone"); assert.deepEqual(m.display_override, ["standalone", "minimal-ui"]);
    assert.equal(m.start_url, "/dashboard"); assert.equal(m.scope, "/");
    for (const purpose of ["any", "maskable"]) assert.ok(m.icons.some((i: { purpose: string; sizes: string }) => i.purpose === purpose && i.sizes === "512x512"), purpose);
    for (const i of m.icons) assert.ok(fs.existsSync(path.join(__dirname, "../public", i.src)), `${i.src} exists`);
    const layout = read("app/layout.tsx");
    assert.match(layout, /appleWebApp: \{ capable: true, title: "Faraj OS", statusBarStyle: "black-translucent" \}/);
    assert.match(layout, /viewportFit: "cover"/); assert.match(layout, /manifest: "\/site\.webmanifest"/);
    assert.match(layout, /<ServiceWorkerRegistration \/>/);
    assert.match(read("public/sw.js"), /STATIC_PATH_PREFIXES = \["\/_next\/static\/"\]/, "shell assets only, never business data");
  });
});

describe("phone shell — what the installed-app audit fixed", () => {
  test("every real control is ≥16px on phones (selects included), so iOS never zooms the shell when a field gains focus", () => {
    // 2026-10-16 (iOS footer fix): the per-class 16px list was replaced by the one !important platform rule — see tests/iosFormFooter.test.ts.
    assert.match(phone, /input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\):not\(\[type="range"\]\):not\(\[type="file"\]\), select, textarea\{font-size:16px !important\}/);
    assert.match(phone, /input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\),select,textarea\{font-size:16px\}/);
    assert.match(phone, /\.field, select\.field, input\.field\{max-width:100%\}/, "a width:auto select never runs past its container");
    assert.match(css, /\.field\{[^}]*font-size:13px/, "desktop density unchanged");
  });
  test("card-head action groups wrap instead of running off the clipped .content; the dashboard period filter takes a full-width scrolling line", () => {
    assert.match(phone, /\.card-head\{flex-wrap:wrap; row-gap:8px\}/);
    assert.match(phone, /\.card-head > div\{flex-wrap:wrap; min-width:0; max-width:100%\}/);
    assert.match(phone, /\.dash-title-row \.rank-filter-bar\{width:100%; max-width:100%; min-width:0\}/);
    assert.match(phone, /\.rank-filter-bar\{margin-bottom:0; flex-wrap:nowrap; overflow-x:auto;/, "the sideways scroll it always declared can now engage");
    const dash = read("components/dashboard/DashboardFilteredSection.tsx");
    assert.match(dash, /className="rank-filter-bar" style=\{\{ marginBottom: 0, flex: "0 1 auto", minWidth: 0 \}\}/, "shrinkable: wraps on an 820px tablet, scrolls on phones");
    assert.doesNotMatch(dash, /flex: "none"/);
  });
  test("standalone only: no pull-to-refresh / rubber-band on the document, no iOS long-press link sheet on controls; nothing resized or hidden", () => {
    const block = css.slice(css.indexOf("@media (display-mode: standalone), (display-mode: minimal-ui){"));
    const body = block.slice(0, block.indexOf("\n}") + 2);
    assert.match(body, /html, body\{overscroll-behavior-y:none\}/);
    assert.match(body, /\.mbn-item, \.nav-item, \.btn, \.icon-btn, \.mini-btn\{-webkit-touch-callout:none\}/);
    assert.doesNotMatch(body, /display:none|font-size|height:/, "standalone changes behaviour only");
  });
  test("shell invariants still hold: one scroll container, fixed bars with safe areas, tables scroll inside .table-wrap, workspace footer pinned", () => {
    assert.match(phone, /html:has\(\.app\), html:has\(\.app\) body\{height:100%; overflow:hidden\}/);
    assert.match(phone, /\.content, \.content:has\(\.dash-fit\)\{\s*height:calc\(100vh[\s\S]*?height:calc\(100dvh - var\(--mobile-topbar-h\) - env\(safe-area-inset-top\) - var\(--mobile-bottomnav-h\) - env\(safe-area-inset-bottom\)\);/);
    assert.match(phone, /\.mobile-bottom-nav\{\s*padding-left:env\(safe-area-inset-left\); padding-right:env\(safe-area-inset-right\);\s*padding-bottom:env\(safe-area-inset-bottom\);/);
    assert.match(phone, /\.app:has\(\.content input:focus, \.content textarea:focus, \.content select:focus\) \.mobile-bottom-nav\{display:none\}/);
    assert.match(css, /\.table-wrap\{overflow-x:auto\}/);
    assert.match(css, /\.modal-ws\{max-width:none;width:100%;height:100%;max-height:100%;/);
  });
});
