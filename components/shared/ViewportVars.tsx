"use client";
import { useEffect } from "react";
import { attachViewportTracking } from "@/lib/viewportVars";

// Keeps `--vv-h/--vv-top/--vv-w/--vv-left` + `data-vv` on <html> in step with window.visualViewport
// (see lib/viewportVars.ts for why: iOS shrinks only the visual viewport for the software keyboard,
// so a fixed form shell must be told the visible rectangle or its footer sits behind the keyboard).
// Renders nothing, reads no data. The whole lifecycle lives in attachViewportTracking so it is
// unit-tested with fakes (tests/iosFormFooter.test.ts); this is just the mount/unmount binding.
export default function ViewportVars() {
  useEffect(() => attachViewportTracking(window, document), []);
  return null;
}
