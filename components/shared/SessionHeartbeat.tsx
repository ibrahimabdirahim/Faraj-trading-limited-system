"use client";
import { useEffect } from "react";
import { HEARTBEAT_INTERVAL_MS } from "@/lib/usageConfig";

const INPUT_EVENTS = ["mousedown", "keydown", "scroll", "touchstart", "mousemove"] as const;

// Reports that this tab is open (every minute while visible), and whether the user touched it since the last report.
export default function SessionHeartbeat() {
  useEffect(() => {
    let active = false;
    const mark = () => { active = true; };
    INPUT_EVENTS.forEach((e) => window.addEventListener(e, mark, { passive: true }));
    const beat = () => {
      if (document.visibilityState !== "visible") return;
      const url = `/api/heartbeat${active ? "?active=1" : ""}`;
      active = false;
      fetch(url, { method: "POST", credentials: "same-origin", keepalive: true }).catch(() => {});
    };
    beat();
    const timer = setInterval(beat, HEARTBEAT_INTERVAL_MS);
    return () => { clearInterval(timer); INPUT_EVENTS.forEach((e) => window.removeEventListener(e, mark)); };
  }, []);
  return null;
}
