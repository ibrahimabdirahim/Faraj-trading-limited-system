// 2026-10-16 "iOS installed app hides footers across all forms". Two iOS-only behaviours, neither
// of which Chromium emulation can show, were defeating the (geometrically correct) form shell:
//  (1) iOS Safari zooms the page when a focused control is under 16px and never zooms back out —
//      and inside every workspace form the density rules (`.modal-ws .field` 14px, grid cells 13px)
//      outranked the phone 16px rules. Once zoomed, a fixed `inset:0` shell is bigger than the
//      visible screen: the footer is off-screen on EVERY form. Android never focus-zooms.
//  (2) iOS shrinks only the visual viewport for the keyboard (Android shrinks the layout viewport),
//      so the pinned footer sat behind the keyboard while a field was focused.
// This file pins the one platform-level font rule, the visual-viewport sizing, and the pure helper.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { applyViewportVars, attachViewportTracking, computeViewportVars, isOverlayControl, type TrackingDocument, type TrackingWindow, type VisualViewportLike } from "../lib/viewportVars";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const css = read("app/globals.css").replace(/\/\*[\s\S]*?\*\//g, "");
const phoneStart = css.indexOf("@media (max-width:768px)", css.indexOf("--mobile-topbar-h:"));
const phone = css.slice(phoneStart);

describe("iOS focus-zoom: every focusable control is ≥16px on phones, whatever density rule a form applies", () => {
  test("the one !important platform rule exists in the phone block and is the only !important font-size in the stylesheet", () => {
    assert.match(phone, /input:not\(\[type="checkbox"\]\):not\(\[type="radio"\]\):not\(\[type="range"\]\):not\(\[type="file"\]\), select, textarea\{font-size:16px !important\}/);
    // Every other !important font-size in the stylesheet must target something that is NOT a focusable
    // control (today: one `.t-sub.num` caption span) — otherwise it could re-shrink a field under 16px.
    for (const m of css.matchAll(/([^{}]+)\{[^}]*font-size:([^;}]*)!important/g)) {
      const [, selector, size] = m;
      if (size.trim() === "16px") continue;
      assert.doesNotMatch(selector, /(^|[\s>+~])(input|select|textarea)\b|\.field\b|\.cur-input/, `${selector.trim()} → ${size.trim()}!important would re-shrink a control`);
    }
    assert.equal((css.match(/font-size:16px !important/g) ?? []).length, 1, "exactly one platform rule");
    assert.doesNotMatch(css.slice(0, phoneStart), /font-size:16px !important/, "desktop density untouched");
  });
  test("the density rules it has to beat are still there (desktop keeps them) — so a plain class rule would NOT have been enough", () => {
    for (const rule of [/\.modal-ws \.field\{[^}]*font-size:14px/, /\.modal-ws \.cur-input input\{[^}]*font-size:14px/, /table\.txf-table td \.field[^{]*\{[^}]*font-size:13px/, /^\.field\{[^}]*font-size:13px/m]) {
      assert.match(css, rule);
    }
  });
});

describe("iOS keyboard: the overlay is sized to the visible rectangle", () => {
  test("phone CSS: every overlay takes top/height/left/width from the vars with inset:0 fallbacks (auto, never 100%); desktop never uses them; only .overlay is compensated", () => {
    assert.match(phone, /\.overlay\{top:var\(--vv-top, 0px\); height:var\(--vv-h, auto\); left:var\(--vv-left, 0px\); width:var\(--vv-w, auto\)\}/);
    assert.match(css, /^\.overlay\{position:fixed;inset:0;z-index:100;/m);
    assert.doesNotMatch(css.slice(0, phoneStart), /--vv-/, "desktop never uses the vars");
    const users = [...css.matchAll(/([^{}]+)\{[^}]*var\(--vv-/g)].map((m) => m[1].trim());
    assert.deepEqual(users, [".overlay"], "the app bars and other fixed elements are never compensated");
    assert.match(phone, /html\[data-vv\] \.modal-ws \.modal-foot\{padding-bottom:10px\}/, "no dead home-indicator padding above the keyboard");
    assert.match(phone, /html\[data-vv\] \.overlay:not\(\.overlay-ws\)\{padding-bottom:16px\}/);
  });
  test("ViewportVars is mounted once in the root layout (covers the app shell and the login page), binds the tested lifecycle, renders nothing", () => {
    const layout = read("app/layout.tsx");
    assert.match(layout, /import ViewportVars from "@\/components\/shared\/ViewportVars";/);
    assert.match(layout, /<body>\{children\}<ServiceWorkerRegistration \/><ViewportVars \/><\/body>/);
    const comp = read("components/shared/ViewportVars.tsx");
    assert.match(comp, /^"use client";/);
    assert.match(comp, /useEffect\(\(\) => attachViewportTracking\(window, document\), \[\]\);/, "the effect's cleanup IS the dispose function");
    assert.match(comp, /return null;\s*\}\s*$/);
  });

  // iPhone 13-class layout viewport: 390×844 CSS px. Keyboard ≈ 300 screen px.
  const L = 844;
  const vv = (o: Partial<VisualViewportLike>): VisualViewportLike => ({ height: L, width: 390, offsetTop: 0, offsetLeft: 0, scale: 1, ...o });

  test("computeViewportVars — scale 1: keyboard open → visible rect; closed → null; jitter → null; garbage → null", () => {
    assert.deepEqual(computeViewportVars(vv({ height: 544 }), L), { "--vv-h": "544px", "--vv-top": "0px", "--vv-w": "390px", "--vv-left": "0px" });
    assert.deepEqual(computeViewportVars(vv({ height: 544.4, offsetTop: 120.6 }), L), { "--vv-h": "544px", "--vv-top": "121px", "--vv-w": "390px", "--vv-left": "0px" });
    assert.equal(computeViewportVars(vv({}), L), null, "no keyboard");
    assert.equal(computeViewportVars(vv({ height: 842.5, offsetTop: 0.5 }), L), null, "sub-3px rounding is not a keyboard");
    assert.deepEqual(computeViewportVars(vv({ height: 700, offsetTop: -3, offsetLeft: -1 }), L), { "--vv-h": "700px", "--vv-top": "0px", "--vv-w": "390px", "--vv-left": "0px" }, "negative offsets clamp to 0");
    for (const bad of [vv({ height: 0 }), vv({ height: NaN }), vv({ width: 0 }), null, undefined]) assert.equal(computeViewportVars(bad, L), null);
    assert.equal(computeViewportVars(vv({ height: 544 }), 0), null, "no layout height → nothing to compare against");
    assert.deepEqual(computeViewportVars(vv({ height: 544, scale: 0 }), L), { "--vv-h": "544px", "--vv-top": "0px", "--vv-w": "390px", "--vv-left": "0px" }, "a bogus scale of 0 is treated as 1, never NaN");
  });
  test("computeViewportVars — pinch-zoom (THE former limitation): zoomed with no keyboard → null; zoomed WITH keyboard → the visible rectangle in CSS px incl. left/width", () => {
    // 1.5×, no keyboard: visual viewport 260×562.67 CSS px covers the whole screen → nothing to do.
    assert.equal(computeViewportVars(vv({ height: L / 1.5, width: 260, offsetTop: 100, offsetLeft: 40, scale: 1.5 }), L), null, "user-controlled zoom is left alone");
    assert.equal(computeViewportVars(vv({ height: L / 3, width: 130, offsetTop: 500, offsetLeft: 200, scale: 3 }), L), null);
    // 1.5× WITH keyboard: 300 screen px covered → visible 544/1.5 = 362.67 CSS px tall, panned to (40,100).
    assert.deepEqual(computeViewportVars(vv({ height: 544 / 1.5, width: 260, offsetTop: 100, offsetLeft: 40, scale: 1.5 }), L),
      { "--vv-h": "363px", "--vv-top": "100px", "--vv-w": "260px", "--vv-left": "40px" }, "the shell takes the visible rectangle so the footer sits above the keys even zoomed");
    // Same keyboard, zoom released back to 1×: plain keyboard vars (left/width = full layout).
    assert.deepEqual(computeViewportVars(vv({ height: 544 }), L), { "--vv-h": "544px", "--vv-top": "0px", "--vv-w": "390px", "--vv-left": "0px" });
  });
  test("computeViewportVars — never a keyboard elsewhere: Safari toolbar collapse (visual and layout move together), Android (layout shrinks with the keyboard), desktop", () => {
    assert.equal(computeViewportVars(vv({ height: 664 }), 664), null);
    assert.equal(computeViewportVars(vv({ height: 739 }), 739), null);
    assert.equal(computeViewportVars(vv({ height: 420, width: 412 }), 420), null, "Android: layout viewport already shrank → native behaviour kept");
    assert.equal(computeViewportVars(vv({ height: 900, width: 1440 }), 900), null);
  });
  test("applyViewportVars sets all four vars + the data-vv flag together, and null removes all five (never leaves one stale)", () => {
    const set = new Map<string, string>(); const attrs = new Set<string>();
    const root = { style: { setProperty: (n: string, v: string) => { set.set(n, v); }, removeProperty: (n: string) => { set.delete(n); } }, setAttribute: (n: string) => { attrs.add(n); }, removeAttribute: (n: string) => { attrs.delete(n); } };
    applyViewportVars(root, { "--vv-h": "544px", "--vv-top": "0px", "--vv-w": "390px", "--vv-left": "0px" });
    assert.deepEqual([...set.entries()], [["--vv-h", "544px"], ["--vv-top", "0px"], ["--vv-w", "390px"], ["--vv-left", "0px"]]); assert.deepEqual([...attrs], ["data-vv"]);
    applyViewportVars(root, null);
    assert.equal(set.size, 0); assert.equal(attrs.size, 0);
  });
  test("isOverlayControl: only form controls inside an .overlay qualify", () => {
    const inOverlay = (tag: string) => ({ tagName: tag, closest: (sel: string) => (sel === ".overlay" ? {} : null) });
    const outside = (tag: string) => ({ tagName: tag, closest: () => null });
    assert.equal(isOverlayControl(inOverlay("INPUT")), true); assert.equal(isOverlayControl(inOverlay("SELECT")), true); assert.equal(isOverlayControl(inOverlay("TEXTAREA")), true);
    assert.equal(isOverlayControl(inOverlay("BUTTON")), false, "a focused button is not scrolled around");
    assert.equal(isOverlayControl(outside("INPUT")), false, "a page field (behind no overlay) is left to the browser");
    assert.equal(isOverlayControl(null), false); assert.equal(isOverlayControl({}), false);
  });

  // ---- Full lifecycle with a fake window/document (deterministic frames) ----
  function harness(initial: Partial<VisualViewportLike> = {}, layoutH = L) {
    const state: VisualViewportLike = vv(initial);
    const listeners = new Map<string, Set<() => void>>();
    const on = (prefix: string) => ({ addEventListener: (t: string, l: () => void) => { (listeners.get(prefix + t) ?? listeners.set(prefix + t, new Set()).get(prefix + t)!).add(l); }, removeEventListener: (t: string, l: () => void) => { listeners.get(prefix + t)?.delete(l); } });
    const frames = new Map<number, () => void>(); let nextFrame = 1; const cancelled: number[] = [];
    const vars = new Map<string, string>(); const attrs = new Set<string>(); const reveals: string[] = [];
    let active: TrackingDocument["activeElement"] = null;
    const control = (name: string) => ({ tagName: "INPUT", closest: (sel: string) => (sel === ".overlay" ? {} : null), scrollIntoView: () => { reveals.push(name); } });
    const win: TrackingWindow = {
      // Getters (not copied values): the fake reports whatever `state` says at read time, like the real API.
      visualViewport: { ...on("vv:"), get height() { return state.height; }, get width() { return state.width; }, get offsetTop() { return state.offsetTop; }, get offsetLeft() { return state.offsetLeft; }, get scale() { return state.scale; } },
      innerHeight: layoutH, ...on("win:"),
      requestAnimationFrame: (cb) => { const id = nextFrame++; frames.set(id, cb); return id; },
      cancelAnimationFrame: (id) => { cancelled.push(id); frames.delete(id); },
    };
    const doc: TrackingDocument = {
      documentElement: { clientHeight: layoutH, style: { setProperty: (n, v) => { vars.set(n, v); }, removeProperty: (n) => { vars.delete(n); } }, setAttribute: (n) => { attrs.add(n); }, removeAttribute: (n) => { attrs.delete(n); } },
      get activeElement() { return active; },
    };
    const fire = (t: string) => { for (const l of listeners.get(t) ?? []) l(); };
    const flush = () => { let n = 0; while (frames.size) { const [id, cb] = [...frames.entries()][0]; frames.delete(id); cb(); n++; if (n > 50) throw new Error("frame loop"); } return n; };
    const snapshot = () => ({ vars: Object.fromEntries(vars), vv: attrs.has("data-vv") });
    return { state, win, doc, fire, flush, snapshot, reveals, cancelled, listenerCount: () => [...listeners.values()].reduce((a, s) => a + s.size, 0), pendingFrames: () => frames.size, focus: (name: string | null) => { active = name ? control(name) : null; } };
  }
  const OPEN = { "--vv-h": "544px", "--vv-top": "0px", "--vv-w": "390px", "--vv-left": "0px" };

  test("lifecycle 1–4: load → form open, keyboard closed → focus → keyboard opens: nothing until the keyboard, then one update, flag on, the edited control re-revealed once", () => {
    const h = harness(); const dispose = attachViewportTracking(h.win, h.doc);
    assert.equal(h.listenerCount(), 4, "vv resize+scroll, window resize+orientationchange");
    assert.deepEqual(h.snapshot(), { vars: {}, vv: false }, "initial load: vars untouched");
    h.focus("qty"); h.fire("vv:scroll"); h.flush();
    assert.deepEqual(h.snapshot(), { vars: {}, vv: false }, "focus alone (no keyboard yet) changes nothing"); assert.deepEqual(h.reveals, []);
    h.state.height = 544; h.fire("vv:resize"); h.fire("vv:scroll"); h.fire("win:resize");
    assert.equal(h.pendingFrames(), 1, "a burst of events coalesces into one frame");
    h.flush();
    assert.deepEqual(h.snapshot(), { vars: OPEN, vv: true }); assert.deepEqual(h.reveals, ["qty"], "re-revealed exactly once");
    dispose();
  });
  test("lifecycle 5–7: visual viewport resizes again (reveal), the user scrolls the form (no event → untouched), a PAN moves only --vv-top and never re-reveals", () => {
    const h = harness({ height: 544 }); h.focus("qty"); const dispose = attachViewportTracking(h.win, h.doc); h.flush();
    assert.deepEqual(h.reveals, ["qty"]);
    h.state.height = 500; h.fire("vv:resize"); h.flush();
    assert.equal(h.snapshot().vars["--vv-h"], "500px"); assert.deepEqual(h.reveals, ["qty", "qty"], "height change → reveal");
    // Manual scrolling inside .modal-body fires no visualViewport event: tracking is not involved at all.
    assert.equal(h.pendingFrames(), 0);
    h.state.offsetTop = 180; h.fire("vv:scroll"); h.flush();
    assert.equal(h.snapshot().vars["--vv-top"], "180px"); assert.equal(h.snapshot().vars["--vv-h"], "500px");
    assert.deepEqual(h.reveals, ["qty", "qty"], "a pan must not yank the user back to the field");
    h.state.offsetTop = 60; h.fire("vv:scroll"); h.flush(); assert.equal(h.snapshot().vars["--vv-top"], "60px"); assert.deepEqual(h.reveals, ["qty", "qty"]);
    dispose();
  });
  test("lifecycle 8 & 11: pinch-zoom while the keyboard is open → shell follows the zoomed visible rectangle (left/width too); zoom back → plain keyboard vars; no cumulative drift", () => {
    const h = harness({ height: 544 }); h.focus("qty"); const dispose = attachViewportTracking(h.win, h.doc); h.flush();
    Object.assign(h.state, { scale: 1.5, height: 544 / 1.5, width: 260, offsetTop: 100, offsetLeft: 40 }); h.fire("vv:resize"); h.fire("vv:scroll"); h.flush();
    assert.deepEqual(h.snapshot(), { vars: { "--vv-h": "363px", "--vv-top": "100px", "--vv-w": "260px", "--vv-left": "40px" }, vv: true });
    assert.deepEqual(h.reveals, ["qty", "qty"], "zoom changed the visible height → one reveal");
    // Pan while zoomed: offsets only.
    Object.assign(h.state, { offsetTop: 140, offsetLeft: 90 }); h.fire("vv:scroll"); h.flush();
    assert.deepEqual(h.snapshot().vars, { "--vv-h": "363px", "--vv-top": "140px", "--vv-w": "260px", "--vv-left": "90px" }); assert.equal(h.reveals.length, 2);
    // Back to 1× with the keyboard still up.
    Object.assign(h.state, { scale: 1, height: 544, width: 390, offsetTop: 0, offsetLeft: 0 }); h.fire("vv:resize"); h.flush();
    assert.deepEqual(h.snapshot(), { vars: OPEN, vv: true }); assert.equal(h.reveals.length, 3);
    // Repeating the identical state produces the identical vars — values are absolute, never accumulated.
    h.fire("vv:resize"); h.flush(); assert.deepEqual(h.snapshot().vars, OPEN); assert.equal(h.reveals.length, 3);
    dispose();
  });
  test("lifecycle 8b: pinch-zoom with the keyboard CLOSED is the user's business — vars stay off at any scale and any pan", () => {
    const h = harness(); const dispose = attachViewportTracking(h.win, h.doc); h.focus("qty");
    for (const [scale, top, left] of [[1.5, 100, 40], [2.4, 500, 150], [3, 0, 0]] as const) {
      Object.assign(h.state, { scale, height: L / scale, width: 390 / scale, offsetTop: top, offsetLeft: left }); h.fire("vv:resize"); h.fire("vv:scroll"); h.flush();
      assert.deepEqual(h.snapshot(), { vars: {}, vv: false }, `scale ${scale}`);
    }
    assert.deepEqual(h.reveals, [], "nothing is scrolled while the user is just zooming/panning");
    dispose();
  });
  test("lifecycle 9–10: focus moves to another control (no height change → no reveal, browser handles it); keyboard dismissed → vars and flag cleared, no stale value", () => {
    const h = harness({ height: 544 }); h.focus("qty"); const dispose = attachViewportTracking(h.win, h.doc); h.flush();
    h.focus("price"); h.state.offsetTop = 30; h.fire("vv:scroll"); h.flush();
    assert.deepEqual(h.reveals, ["qty"], "iOS pans to the newly focused field itself; we don't fight it");
    h.state.height = L; h.state.offsetTop = 0; h.fire("vv:resize"); h.flush();
    assert.deepEqual(h.snapshot(), { vars: {}, vv: false });
    assert.deepEqual(h.reveals, ["qty"], "closing never scrolls");
    dispose();
  });
  test("lifecycle 12–13 + cycles: three open/close cycles are idempotent; dispose removes every listener, cancels the pending frame, clears vars; later events are inert", () => {
    const h = harness(); h.focus("qty"); const dispose = attachViewportTracking(h.win, h.doc);
    for (let i = 0; i < 3; i++) {
      h.state.height = 544; h.fire("vv:resize"); h.flush(); assert.deepEqual(h.snapshot(), { vars: OPEN, vv: true }, `cycle ${i} open`);
      h.state.height = L; h.fire("vv:resize"); h.flush(); assert.deepEqual(h.snapshot(), { vars: {}, vv: false }, `cycle ${i} closed`);
    }
    assert.equal(h.reveals.length, 3, "one reveal per keyboard opening");
    h.state.height = 544; h.fire("vv:resize"); // keyboard opening — frame pending, form closes / component unmounts now
    assert.equal(h.pendingFrames(), 1);
    dispose();
    assert.equal(h.listenerCount(), 0); assert.equal(h.pendingFrames(), 0); assert.equal(h.cancelled.length, 1);
    assert.deepEqual(h.snapshot(), { vars: {}, vv: false }, "nothing stale survives unmount");
    h.fire("vv:resize"); h.fire("win:resize"); assert.equal(h.pendingFrames(), 0, "detached: events no longer schedule work");
  });
  test("no visualViewport API (old browser / SSR-like): attach is a no-op and dispose is safe", () => {
    const h = harness(); (h.win as { visualViewport: unknown }).visualViewport = null;
    const dispose = attachViewportTracking(h.win, h.doc); assert.equal(h.listenerCount(), 0); dispose(); assert.deepEqual(h.snapshot(), { vars: {}, vv: false });
  });
});

describe("plain dialogs: every shell shares the one .overlay implementation the viewport rule targets", () => {
  test("all `className=\"overlay\"` shells (46 across the codebase) render .modal → .modal-body, carry no per-dialog viewport sizing, and the phone dialog rule caps them inside the (keyboard-aware) overlay", () => {
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => d.isDirectory() ? walk(path.join(dir, d.name)) : d.name.endsWith(".tsx") ? [path.join(dir, d.name)] : []);
    const files = [...walk(path.join(__dirname, "../components")), ...walk(path.join(__dirname, "../app"))];
    let shells = 0; const offenders: string[] = [];
    for (const f of files) {
      const src = fs.readFileSync(f, "utf8");
      const n = (src.match(/className="overlay"/g) ?? []).length; if (!n) continue;
      shells += n;
      // The Faraj AI chat panel (disabled product-wide; never re-enabled) uses the overlay as a full-height
      // chat surface, not a head/body/foot dialog — it is not a form and is excluded from the structure check.
      if (f.endsWith("components/layout/FarajAIPanel.tsx")) continue;
      if (!/className="modal(?: modal-lg)?"/.test(src) || !/className="modal-body"/.test(src)) offenders.push(`${path.relative(path.join(__dirname, ".."), f)}: no .modal/.modal-body`);
      if (/className="(overlay|modal|modal modal-lg)"[^>]*style=\{\{[^}]*(height|top|bottom|position|inset)/.test(src)) offenders.push(`${path.relative(path.join(__dirname, ".."), f)}: inline viewport sizing on the shell`);
    }
    assert.equal(shells, 49, "plain .overlay shells (update deliberately when a dialog is added/removed) — 47 since 2026-10-19 (DeleteProductButton); 49 since 2026-10-30 (CategoriesTable: Category Details + Activate/Deactivate confirmation); 50 since 2026-11-02 (DeclarerStockAdjustmentForm); 49 since 2026-11-07 (DeclarerStockGroupModal moved to the opt-in large .overlay-stock window)");
    assert.deepEqual(offenders, []);
    // The phone dialog rule (tests/mobileFormFooter.test.ts pins its body) is what makes every one of them a
    // head/body/foot column no taller than the overlay — which the keyboard vars now shrink.
    assert.match(phone, /\.overlay:not\(\.overlay-ws\) > \.modal:not\(\.modal-ws\)\{display:flex; flex-direction:column; max-height:100%\}/);
    assert.match(phone, /\.overlay:not\(\.overlay-ws\) > \.modal:not\(\.modal-ws\) > \.modal-body\{flex:1 1 auto; min-height:0; overflow-y:auto;/);
    // The two `.overlay-lg` large modals (not exercised in the browser — their triggers need data the admin
    // test account has none of) are plain `.modal`/`.modal modal-lg` children of `.overlay`, so the same
    // (0,4,0) phone rule outranks `.modal-lg{max-height:90vh}` / the ≤768 `.modal-lg{max-height:calc(100dvh…)}`
    // (both (0,1,0)) and caps them inside the keyboard-sized overlay too.
    const tsm = read("components/suppliers/TransporterStatementModal.tsx");
    assert.match(tsm, /className="overlay overlay-lg"/); assert.match(tsm, /className="modal modal-lg"/); assert.match(tsm, /className="modal-body"/); assert.match(tsm, /className="modal-foot"/);
    // The Branch Performance report preview is a `.modal` under `.overlay` too (its own report layout
    // inside, no .modal-body) — the overlay still shrinks with the keyboard; it has no inputs of its own.
    const bpr = read("components/branchProfit/BranchPerformanceReportModal.tsx");
    assert.match(bpr, /className="overlay report-preview-overlay"/); assert.match(bpr, /className="modal"/); assert.doesNotMatch(bpr, /<(input|select|textarea)\b/);
    assert.match(css, /^\.modal-lg\{max-width:960px;max-height:90vh;display:flex;flex-direction:column\}/m);
  });
  test("Set New Price dialog: Escape-to-close was never implemented there (only components/shared/Modal.tsx handles Escape among plain dialogs) — pre-existing, untouched by the viewport work", () => {
    const src = read("components/inventory/SetStockPriceModal.tsx");
    assert.doesNotMatch(src, /Escape|keydown/);
    assert.match(src, /className="overlay" onMouseDown=\{\(e\) => \{ if \(e\.target === e\.currentTarget\) onClose\(\); \}\}/, "backdrop tap and the Close/Cancel buttons are its close paths");
  });
});

describe("shared shell structure (what the geometry fix relies on) is unchanged", () => {
  test("FormWorkspace renders head → body → foot inside .overlay-ws/.modal-ws; body is the only scroller; head/foot never shrink; footer carries the bottom safe area once", () => {
    const fw = read("components/shared/FormWorkspace.tsx");
    assert.match(fw, /<div className="overlay overlay-ws"[\s\S]*<div className="modal modal-ws"[\s\S]*<div className="modal-head">[\s\S]*className=\{bodyClassName \? `modal-body \$\{bodyClassName\}` : "modal-body"\}[\s\S]*<div className="modal-foot">/);
    assert.match(css, /\.modal-ws\{max-width:none;width:100%;height:100%;max-height:100%;border-radius:0;border:0;display:flex;flex-direction:column;/);
    assert.match(css, /\.modal-ws \.modal-head\{flex:none;/);
    assert.match(css, /\.modal-ws \.modal-body\{flex:1;min-height:0;overflow-y:auto;/);
    assert.match(css, /\.modal-ws \.modal-foot\{flex:none;/);
    assert.match(css, /\.modal-ws \.modal-foot\{padding:10px max\(14px,env\(safe-area-inset-right\)\) calc\(10px \+ env\(safe-area-inset-bottom\)\) max\(14px,env\(safe-area-inset-left\)\)\}/);
    assert.match(css, /\.overlay-ws\{padding:0;align-items:stretch;justify-content:stretch;overflow:hidden;backdrop-filter:none;/, "no backdrop-filter/transform on the shell → nothing makes it a clipping containing block");
    const safeBottom = (css.match(/\.modal-ws[^{]*\{[^}]*safe-area-inset-bottom/g) ?? []).length;
    assert.equal(safeBottom, 1, "the bottom safe area is applied to the workspace exactly once (the footer)");
    assert.match(fw, /document\.body\.style\.overflow = "hidden";[\s\S]*document\.body\.style\.overflow = prevOverflow;/, "scroll lock + restore unchanged");
    assert.match(fw, /if \(e\.key === "Escape"\) onCloseRef\.current\(\);/, "Escape close unchanged");
    assert.match(fw, /closeRef\.current\?\.focus\(\);/, "focus lands on the close control (a button — never a field, so opening a form never raises the keyboard)");
  });
});
