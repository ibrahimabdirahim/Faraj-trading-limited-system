"use client";
import { useState } from "react";
import Icon from "@/components/shared/Icon";
import { getPerfDiagnostics, type PerfEntry } from "@/app/actions";
import { toast } from "@/lib/toast";
import { formatLocalTime } from "@/lib/timezone";

// TEMPORARY diagnostic panel (2026-09-16 "Performance Root-Cause Investigation — Login + Button
// Clicks") — read-only view of lib/perfMonitor.ts's real, already-captured server-side stage
// timing for login() and the shared (app)/layout.tsx (which runs on every authenticated
// navigation — the closest proxy this app has for "click a button, load a new page"). See
// getPerfDiagnostics' own comment (app/actions.ts). Meant to be removed once the bottleneck is
// confirmed and addressed.
function Section({ title, entries, tz }: { title: string; entries: PerfEntry[]; tz: string }) {
  if (entries.length === 0) {
    return (
      <div>
        <div style={{ fontWeight: 650, marginBottom: 6 }}>{title}</div>
        <div style={{ fontSize: 12.5, color: "var(--muted)" }}>No requests captured yet — this fills in as real logins/navigations happen.</div>
      </div>
    );
  }
  const avgTotal = entries.reduce((a, e) => a + e.totalMs, 0) / entries.length;
  return (
    <div>
      <div style={{ display: "flex", alignItems: "baseline", gap: 8, marginBottom: 6 }}>
        <div style={{ fontWeight: 650 }}>{title}</div>
        <span style={{ fontSize: 11.5, color: "var(--muted)" }}>{entries.length} captured · avg {avgTotal.toFixed(0)}ms</span>
      </div>
      <div className="table-wrap">
        <table className="dash-table">
          <thead>
            <tr>
              <th>Time</th><th>Total</th>
              {entries[0].stages.map((s) => <th key={s.name}>{s.name}</th>)}
            </tr>
          </thead>
          <tbody>
            {entries.map((e, i) => (
              <tr key={i}>
                <td style={{ whiteSpace: "nowrap", color: "var(--muted)" }}>{formatLocalTime(e.at, tz, { withZone: true })}</td>
                <td className="num" style={{ fontWeight: 650 }}>{e.totalMs.toFixed(0)}ms</td>
                {e.stages.map((s) => <td key={s.name} className="num">{s.ms.toFixed(0)}ms</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export default function PerfDiagnosticPanel({ tz }: { tz: string }) {
  const [data, setData] = useState<{ login: PerfEntry[]; layout: PerfEntry[] } | null>(null);
  const [running, setRunning] = useState(false);

  async function run() {
    setRunning(true);
    try {
      const res = await getPerfDiagnostics();
      if (res.ok) setData({ login: res.login, layout: res.layout });
      else toast("Could not run", res.error, "err");
    } catch {
      toast("Something went wrong", "Please try again", "err");
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="card" style={{ marginTop: 16 }}>
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
        <div style={{ fontSize: 13, color: "var(--muted)" }}>
          Performance diagnostic — real server-side stage timing already captured from actual
          logins and navigations (an in-memory rolling window, last 30 of each). Log in and click
          around first, then refresh this to see it filled in.
        </div>
        <button className="btn btn-primary" onClick={run} disabled={running}>
          <Icon name="chart" className="ico" size={16} />{running ? "Loading…" : data ? "Refresh" : "Load Diagnostic"}
        </button>
      </div>

      {data && (
        <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
          <Section title="Login (click Login → session created, right before redirect)" entries={data.login} tz={tz} />
          <Section title="Authenticated layout (runs on EVERY navigation/button click that loads a new page)" entries={data.layout} tz={tz} />
        </div>
      )}
    </div>
  );
}
