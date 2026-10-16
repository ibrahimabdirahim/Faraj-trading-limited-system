// 2026-10-16 "Mobile form footers / hidden action buttons" — the one shared layout every form shell
// in Faraj OS uses (FormWorkspace and the 27 hand-rolled `.modal.modal-ws` forms share the same
// `.overlay-ws/.modal-ws` CSS). Root cause: two later `.overlay{padding…}` rules in the ≤640/≤768px
// blocks had the same specificity as `.overlay-ws{padding:0}` and won by order, so the workspace
// overlay got 16px (+ env(safe-area-inset-top/bottom) on an installed iPhone) of padding; the
// 100dvh-tall modal then overflowed its overflow:hidden overlay and the pinned action footer was
// pushed past the viewport — the entire footer on iOS (≈80px of insets), 16px on Android (0 insets).
// Fix: those rules exclude the workspace (`.overlay:not(.overlay-ws)`) and the modal fills 100% of
// its fixed, inset:0 overlay (the dynamic visual viewport) instead of sizing itself.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const css = read("app/globals.css");
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "");
const noComments = stripComments(css);

describe("shared workspace shell — one scroll region, pinned footer, sized to the viewport", () => {
  test("no `.overlay` padding rule anywhere in the stylesheet reaches the workspace: every later padding override is scoped with :not(.overlay-ws)", () => {
    const plainOverlayRules = [...noComments.matchAll(/(^|[\s}])\.overlay\s*\{([^}]*)\}/g)].map((m) => m[2]);
    const padded = plainOverlayRules.filter((body) => /padding/.test(body));
    assert.equal(padded.length, 1, `only the base .overlay rule may set padding (found ${padded.length})`);
    assert.ok(noComments.indexOf(".overlay{position:fixed;inset:0") < noComments.indexOf(".overlay-ws{padding:0"), "the base rule precedes .overlay-ws{padding:0}, which therefore wins over it");
    assert.match(noComments, /@media \(max-width:640px\)\{[^@]*\.overlay:not\(\.overlay-ws\)\{padding:16px 12px\}/);
    assert.match(noComments, /\.overlay:not\(\.overlay-ws\)\{padding-top:calc\(16px \+ env\(safe-area-inset-top\)\); padding-bottom:calc\(16px \+ env\(safe-area-inset-bottom\)\);/);
  });
  test("the workspace fills its overlay: padding 0, overflow hidden on the overlay; modal height 100% / max-height 100% at every width (never a self-sized 100vh/100dvh that can exceed a padded parent)", () => {
    assert.match(noComments, /\.overlay-ws\{padding:0;align-items:stretch;justify-content:stretch;overflow:hidden;/);
    assert.match(noComments, /\.modal-ws\{max-width:none;width:100%;height:100%;max-height:100%;border-radius:0;border:0;display:flex;flex-direction:column;/);
    assert.match(noComments, /@media \(max-width:768px\)\{\s*\.overlay-ws\{padding:0\}\s*\.modal-ws\{height:100%;max-height:100%\}/);
    assert.doesNotMatch(noComments, /\.modal-ws\{[^}]*100d?vh/, "no viewport-unit height on the workspace modal");
  });
  test("header and footer are pinned (flex:none), the body is the only scroll region, the phone footer carries the home-indicator inset and 44px targets", () => {
    assert.match(noComments, /\.modal-ws \.modal-head\{flex:none;/);
    assert.match(noComments, /\.modal-ws \.modal-body\{flex:1;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;/);
    assert.match(noComments, /\.modal-ws \.modal-foot\{flex:none;/);
    assert.match(noComments, /\.modal-ws \.modal-foot\{padding:10px max\(14px,env\(safe-area-inset-right\)\) calc\(10px \+ env\(safe-area-inset-bottom\)\) max\(14px,env\(safe-area-inset-left\)\)\}/);
    assert.match(noComments, /\.modal-ws \.modal-foot \.btn\{min-height:44px\}/);
    assert.match(noComments, /\.modal-ws \.modal-foot \.btn\{flex:1 1 auto;justify-content:center\}/, "several actions share the row and wrap, never clip");
  });
  test("phone dialogs (plain .modal) get the same shape: capped at the padded overlay, pinned head/foot, scrolling body — so Cancel / Confirm / Close never leave the viewport", () => {
    assert.match(noComments, /\.overlay:not\(\.overlay-ws\) > \.modal:not\(\.modal-ws\)\{display:flex; flex-direction:column; max-height:100%\}/);
    assert.match(noComments, /\.overlay:not\(\.overlay-ws\) > \.modal:not\(\.modal-ws\) > \.modal-head, \.overlay:not\(\.overlay-ws\) > \.modal:not\(\.modal-ws\) > \.modal-foot\{flex:none\}/);
    assert.match(noComments, /\.overlay:not\(\.overlay-ws\) > \.modal:not\(\.modal-ws\) > \.modal-body\{flex:1 1 auto; min-height:0; overflow-y:auto;/);
    const mobileBlock = noComments.slice(noComments.indexOf("INSTALLED-APP SHELL") >= 0 ? noComments.indexOf("INSTALLED-APP SHELL") : noComments.lastIndexOf("@media (max-width:768px){"));
    assert.ok(mobileBlock.includes(".modal:not(.modal-ws){display:flex"), "phone-only: inside the ≤768px block, desktop dialogs untouched");
  });
  test("the fixed mobile bottom navigation sits under the overlay (z 60 < 100) and page content is padded above it; opening/closing a workspace restores body scrolling", () => {
    assert.match(noComments, /\.mobile-bottom-nav\{\s*display:flex; position:fixed; bottom:0; left:0; right:0; z-index:60;/);
    assert.match(noComments, /\.overlay\{position:fixed;inset:0;z-index:100;/);
    assert.match(noComments, /padding:12px 12px calc\(var\(--mobile-bottomnav-h\) \+ env\(safe-area-inset-bottom\) \+ 16px\)/);
    const fw = read("components/shared/FormWorkspace.tsx");
    assert.match(fw, /const prevOverflow = document\.body\.style\.overflow;\s*document\.body\.style\.overflow = "hidden";/);
    assert.match(fw, /document\.body\.style\.overflow = prevOverflow;/);
    assert.match(read("app/layout.tsx"), /viewportFit: "cover"/, "env(safe-area-inset-*) only resolves with viewport-fit=cover");
  });
  test("every form shell in the app uses the same two classes, so the fix covers all of them; no form carries its own overlay padding or viewport-height override", () => {
    const walk = (d: string): string[] => fs.readdirSync(path.join(__dirname, "..", d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]));
    const shells = walk("components").filter((f) => f.endsWith(".tsx") && /className="modal modal-ws"/.test(read(f)));
    assert.ok(shells.length >= 25, `${shells.length} workspace forms found`);
    for (const f of shells) {
      const src = read(f);
      assert.match(src, /className="overlay overlay-ws"/, `${f}: workspace overlay`);
      const code = src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n").replace(/\/\/.*$/gm, "");
      assert.doesNotMatch(code, /100vh|100dvh|safe-area-inset/, `${f}: no per-form viewport sizing`);
    }
  });
});
