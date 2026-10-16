// Visual-viewport → CSS custom properties (2026-10-16 "iOS installed app hides form footers").
//
// Why this exists: a `position:fixed; inset:0` overlay is sized by the LAYOUT viewport. Android
// Chrome shrinks the layout viewport when the software keyboard opens, so a pinned form footer
// rides up above the keyboard. iOS never does: only the VISUAL viewport shrinks (and may pan), so
// the footer stays where the keyboard now is — "the Save button is gone" on every form while a
// field is focused, and the installed app has no keyboard accessory bar to dismiss it with.
// `window.visualViewport` reports the region the user can actually see; these vars let the phone
// CSS (`.overlay{top/height/left/width:var(--vv-*)}`, app/globals.css ≤768px) size the form shell
// to it. Everything here is DOM-shaped but dependency-free so the whole lifecycle is unit-tested
// (tests/iosFormFooter.test.ts); components/shared/ViewportVars.tsx is a one-line React wrapper.
export type VisualViewportLike = { height: number; width: number; offsetTop: number; offsetLeft: number; scale: number };
export type ViewportVars = { "--vv-h": string; "--vv-top": string; "--vv-w": string; "--vv-left": string } | null;

// Is the software keyboard (or anything else) hiding part of the layout viewport?
//
// The visual viewport is measured in CSS px of the CURRENT zoom, so at 1.5× a full-screen visual
// viewport is 1/1.5 of the layout height — height alone cannot tell "zoomed" from "keyboard". In
// SCREEN terms the visual viewport covers `height × scale` layout px; the layout viewport covers
// `layoutHeight`. The difference is exactly what the keyboard is covering, whatever the zoom:
//   no keyboard, any zoom  → height × scale ≈ layoutHeight          → null (nothing to adjust)
//   keyboard, scale 1      → height ≈ layoutHeight − keyboard        → vars
//   keyboard, zoomed       → height × scale ≈ layoutHeight − keyboard → vars (the shell takes the
//                             visible rectangle in CSS px: left/width too, since a zoomed visual
//                             viewport is also narrower than the layout)
//   Android keyboard       → the LAYOUT viewport shrank with it: equal → null (native behaviour)
// `layoutHeight` is documentElement.clientHeight — the layout viewport in CSS px, unaffected by
// zoom AND by the iOS keyboard (unlike window.innerHeight, which iOS scales with pinch-zoom).
// No keyboard height is assumed: any covering ≥ COVERED_MIN_PX counts; below that is rounding.
export const COVERED_MIN_PX = 3;

export function computeViewportVars(vv: VisualViewportLike | null | undefined, layoutHeight: number): ViewportVars {
  if (!vv || !(layoutHeight > 0)) return null;
  const scale = vv.scale > 0 ? vv.scale : 1;
  const h = Math.round(vv.height); const w = Math.round(vv.width);
  if (!(h > 0) || !(w > 0)) return null;
  const covered = layoutHeight - vv.height * scale;
  if (!(covered >= COVERED_MIN_PX)) return null;
  const top = Math.max(0, Math.round(vv.offsetTop)); const left = Math.max(0, Math.round(vv.offsetLeft));
  return { "--vv-h": `${h}px`, "--vv-top": `${top}px`, "--vv-w": `${w}px`, "--vv-left": `${left}px` };
}

export const VIEWPORT_VAR_NAMES = ["--vv-h", "--vv-top", "--vv-w", "--vv-left"] as const;
// Present on <html> exactly while the vars are set — i.e. while the keyboard covers part of the
// layout viewport. CSS uses it to drop the home-indicator padding from the pinned footer, since
// the keyboard is covering the home indicator then (app/globals.css ≤768px).
export const VIEWPORT_ATTR = "data-vv";

export type ViewportRoot = {
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): void };
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
};

export function applyViewportVars(root: ViewportRoot, vars: ViewportVars): void {
  if (!vars) {
    for (const n of VIEWPORT_VAR_NAMES) root.style.removeProperty(n);
    root.removeAttribute(VIEWPORT_ATTR);
    return;
  }
  for (const n of VIEWPORT_VAR_NAMES) root.style.setProperty(n, vars[n]);
  root.setAttribute(VIEWPORT_ATTR, "");
}

// Is this element a focusable form control inside an overlay (form shell or dialog)? Tracking
// re-reveals it after the shell has been resized to the visible region — the resize moves the
// body's content, so the field iOS had just panned into view may otherwise end up under the footer
// or below the keyboard.
export type ControlLike = { tagName?: string; closest?: (sel: string) => unknown; scrollIntoView?: (opts: { block: "nearest"; inline: "nearest" }) => void };
export function isOverlayControl(el: ControlLike | null | undefined): boolean {
  if (!el || !el.tagName || typeof el.closest !== "function") return false;
  if (!/^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName)) return false;
  return !!el.closest(".overlay");
}

// ---- Lifecycle -----------------------------------------------------------------------------------
type Listener = () => void;
type EventTargetLike = { addEventListener(type: string, l: Listener): void; removeEventListener(type: string, l: Listener): void };
export type TrackingWindow = {
  visualViewport: (VisualViewportLike & EventTargetLike) | null | undefined;
  innerHeight: number;
  requestAnimationFrame(cb: () => void): number;
  cancelAnimationFrame(id: number): void;
} & EventTargetLike;
export type TrackingDocument = {
  documentElement: ViewportRoot & { clientHeight: number };
  activeElement: ControlLike | null;
};

export const VV_EVENTS = ["resize", "scroll"] as const;
export const WINDOW_EVENTS = ["resize", "orientationchange"] as const;

// Wires the visual viewport to the root vars. Returns the dispose function (removes every listener,
// cancels a pending frame, clears the vars). Events within one frame coalesce into ONE update, so a
// burst of resize+scroll during the keyboard animation costs one layout pass.
export function attachViewportTracking(win: TrackingWindow, doc: TrackingDocument): () => void {
  const vv = win.visualViewport;
  if (!vv) return () => {};
  let frame = 0;
  let lastH: string | null = null;
  const update = () => {
    frame = 0;
    const vars = computeViewportVars(vv, doc.documentElement.clientHeight || win.innerHeight);
    applyViewportVars(doc.documentElement, vars);
    // The visible HEIGHT changed (keyboard opened / resized / closed, or the zoom changed while it
    // is up) — not a mere pan. The shell was just re-laid out to the new region, which moves the
    // body's content, so bring the control being edited back into its (now different) scroll body.
    // `nearest` is a no-op when it is already visible, so this never fights the user's own
    // scrolling; pans (offset-only changes) deliberately don't trigger it.
    const h = vars ? vars["--vv-h"] : null;
    if (h !== lastH) {
      lastH = h;
      const active = doc.activeElement;
      if (h && isOverlayControl(active) && typeof active?.scrollIntoView === "function") {
        const el = active;
        win.requestAnimationFrame(() => { el.scrollIntoView?.({ block: "nearest", inline: "nearest" }); });
      }
    }
  };
  const schedule = () => { if (!frame) frame = win.requestAnimationFrame(update); };
  for (const t of VV_EVENTS) vv.addEventListener(t, schedule);
  for (const t of WINDOW_EVENTS) win.addEventListener(t, schedule);
  update();
  return () => {
    for (const t of VV_EVENTS) vv.removeEventListener(t, schedule);
    for (const t of WINDOW_EVENTS) win.removeEventListener(t, schedule);
    if (frame) { win.cancelAnimationFrame(frame); frame = 0; }
    applyViewportVars(doc.documentElement, null);
  };
}
