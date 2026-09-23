"use client";
import { useEffect } from "react";

// Registers /sw.js (the app-shell-only service worker — see public/sw.js's own header for the
// strict "static assets only, never business data" rule) in production builds. In development
// any previously registered worker is removed so hot reloads never fight a stale asset cache.
// Renders nothing; no session or user data is touched.
export default function ServiceWorkerRegistration() {
  useEffect(() => {
    if (typeof window === "undefined" || !("serviceWorker" in navigator)) return;
    if (process.env.NODE_ENV !== "production") {
      navigator.serviceWorker.getRegistrations().then((rs) => rs.forEach((r) => r.unregister())).catch(() => {});
      return;
    }
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});
  }, []);
  return null;
}
