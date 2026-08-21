"use client";
import { useEffect, useState } from "react";
import { formatLocalTime } from "@/lib/timezone";

// Always shows the time in the configured company timezone (`tz`, passed down from a Server
// Component that resolved it via getConfiguredTimezone()) — deliberately NOT the viewer's own
// browser timezone, which is what a bare `new Date().toLocaleTimeString()` would show instead.
export default function LiveClock({ tz }: { tz: string }) {
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    // Starting at null (rendered as nothing) and setting the real time only after mount
    // avoids a server/client mismatch — the server has no meaningful "current time" to
    // render for a clock that's supposed to show the viewer's own clock.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);

  if (!now) return null;
  return <>{formatLocalTime(now, tz, { withZone: true })}</>;
}
