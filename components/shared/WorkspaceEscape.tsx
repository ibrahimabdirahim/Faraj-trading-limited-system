"use client";
import { useEffect } from "react";

// Escape-to-close for every hand-rolled full-screen form workspace (2026-09-24). Mounted once in
// the app layout. When the topmost open overlay is an `.overlay-ws` that FormWorkspace does not
// already manage (`data-ws-managed`), Escape activates that form's OWN close button — so the
// form's existing close semantics (reset, confirmation, unsaved-change handling) run exactly as
// a click would. A small confirmation dialog stacked on top is left alone: it is the topmost
// overlay and is not a workspace, so nothing happens. Never reads or writes any form data.
export default function WorkspaceEscape() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const overlays = document.querySelectorAll<HTMLElement>(".overlay");
      const top = overlays[overlays.length - 1];
      if (!top || !top.classList.contains("overlay-ws") || top.hasAttribute("data-ws-managed")) return;
      top.querySelector<HTMLButtonElement>(".modal-head .close")?.click();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return null;
}
