// Regression tests for the 2026-09-21 "mobile landing page can't scroll" fix.
//
// Root cause: the signed-in app shell's mobile rule `html,body{height:100%; overflow:hidden}` was
// global, so every page WITHOUT the shell's own `.content` scroll container (the public landing
// page, /os, the print pages) was frozen at one viewport tall. Second defect: the landing header's
// backdrop-filter made it the containing block of its position:fixed mobile drawer.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const css = read("app/globals.css");
const cssCode = css.replace(/\/\*[\s\S]*?\*\//g, "");
const header = read("components/marketing/LandingHeader.tsx").replace(/^\s*\/\/.*$/gm, "");

describe("the document scroll lock belongs to the app shell only", () => {
  test("no unscoped html/body overflow or height lock exists anywhere in the stylesheet", () => {
    for (const m of cssCode.matchAll(/(^|[},])\s*(html\s*,\s*body|body|html)\s*\{([^}]*)\}/g)) {
      assert.doesNotMatch(m[3], /overflow(-y)?\s*:\s*hidden|(^|;)\s*height\s*:\s*100/, `unscoped lock: ${m[0].trim()}`);
    }
  });

  test("the lock is still applied to pages that render the app shell", () => {
    assert.match(css, /html:has\(\.app\), html:has\(\.app\) body\{height:100%; overflow:hidden\}/);
    assert.match(read("app/(app)/layout.tsx"), /className="app"/);
    assert.doesNotMatch(read("app/page.tsx"), /className="app"/);
  });

  test("the landing page sets no page-level height, overflow or touch lock of its own", () => {
    const lp = css.slice(css.indexOf("PUBLIC LANDING PAGE"));
    const root = lp.match(/\.lp-root\{([^}]*)\}/)![1];
    assert.doesNotMatch(root, /overflow|height|touch-action/);
    assert.doesNotMatch(lp, /100vh|touch-action:none[^}]*\}\s*\.lp-(root|hero|section)/);
    for (const f of ["app/page.tsx", "components/marketing/LandingHeader.tsx", "components/marketing/LandingMobileNav.tsx", "components/marketing/LandingFooter.tsx"]) {
      assert.doesNotMatch(read(f), /body\.style|documentElement\.style|preventDefault|touchmove/, f);
    }
  });
});

describe("mobile menu", () => {
  test("checkbox, backdrop and drawer are siblings of <header>, never inside it (backdrop-filter containing block)", () => {
    const headerEl = header.slice(header.indexOf("<header className"), header.indexOf("</header>"));
    assert.doesNotMatch(headerEl, /lp-mnav-check|lp-mnav-panel|lp-mnav-backdrop/);
    const order = ["lp-mnav-check", "<header className", "</header>", "lp-mnav-backdrop", "lp-mnav-panel"].map((m) => header.indexOf(m));
    assert.deepEqual([...order].sort((a, b) => a - b), order, "the checkbox must precede its ~ siblings");
    assert.match(css, /\.lp-header\{[^}]*backdrop-filter/);
  });

  test("the closed drawer adds no sideways width; an over-tall drawer scrolls itself; only the open backdrop blocks touch", () => {
    const panel = cssCode.match(/\.lp-mnav-panel\{position:fixed[^}]*\}/)![0];
    assert.match(panel, /visibility:hidden/);
    assert.match(panel, /overflow-y:auto; overscroll-behavior:contain/);
    assert.match(css, /\.lp-mnav-check:checked ~ \.lp-mnav-panel\{transform:translateX\(0\); visibility:visible/);
    assert.match(cssCode, /\.lp-mnav-check:checked ~ \.lp-mnav-backdrop\{[^}]*touch-action:none\}/);
    assert.equal(cssCode.split("touch-action:none").length - 1, 1, "touch-action:none appears exactly once — on the open backdrop");
  });

  test("it can be closed (close control + backdrop) and closes itself when a link is tapped", () => {
    assert.match(header, /<label htmlFor="lp-mnav" className="lp-mnav-close" aria-label="Close menu">/);
    assert.match(header, /<label htmlFor="lp-mnav" className="lp-mnav-backdrop"/);
    const nav = read("components/marketing/LandingMobileNav.tsx");
    assert.match(nav, /box\.checked = false/);
    assert.match(nav, /<a key=\{l\.href\} href=\{l\.href\} onClick=\{close\}>/);
  });

  test("anchor targets clear the sticky header", () => {
    assert.match(css, /\.lp-root section\[id\]\{scroll-margin-top:64px\}/);
  });
});
