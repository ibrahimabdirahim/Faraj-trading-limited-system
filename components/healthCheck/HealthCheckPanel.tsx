"use client";
import { useState } from "react";
import Icon from "@/components/shared/Icon";
import { getSystemHealthCheck } from "@/app/actions";
import { toast } from "@/lib/toast";
import { formatLocalDateTime } from "@/lib/timezone";

type Result = { name: string; status: "pass" | "warning" | "fail" | "unknown"; detail: string; issues: string[] };

// Green = Healthy, Yellow = Warning, Red = Error, Gray = Unknown — the same 4-color convention
// this app already uses everywhere else for status (good/warn/crit), plus one new neutral tag
// for "couldn't be determined," which is not the same thing as a confirmed failure.
const STATUS_LABEL: Record<Result["status"], string> = { pass: "HEALTHY", warning: "WARNING", fail: "ERROR", unknown: "UNKNOWN" };
const STATUS_TAG: Record<Result["status"], string> = { pass: "tag good", warning: "tag warn", fail: "tag crit", unknown: "tag neutral" };

export default function HealthCheckPanel({ tz }: { tz: string }) {
  const [results, setResults] = useState<Result[] | null>(null);
  const [running, setRunning] = useState(false);
  const [ranAt, setRanAt] = useState<Date | null>(null);

  async function run() {
    setRunning(true);
    try {
      const res = await getSystemHealthCheck();
      if (res.ok) { setResults(res.results); setRanAt(new Date()); }
      else toast("Could not run", res.error, "err");
    } catch {
      toast("Something went wrong", "Please try again", "err");
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="card">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 14 }}>
        <div style={{ fontSize: 13, color: "var(--muted)" }}>
          {ranAt ? `Last run: ${formatLocalDateTime(ranAt, tz, { withZone: true })}` : "Runs a live reconciliation sweep across every supplier, branch, and transaction table."}
        </div>
        <button className="btn btn-primary" onClick={run} disabled={running}>
          <Icon name="shield" className="ico" size={16} />{running ? "Running…" : results ? "Run again" : "Run Health Check"}
        </button>
      </div>

      {results && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {results.map((r) => (
            <div key={r.name} className="card" style={{ padding: "14px 16px" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
                <div style={{ fontWeight: 650 }}>{r.name}</div>
                <span className={STATUS_TAG[r.status]}>{STATUS_LABEL[r.status]}</span>
              </div>
              <div style={{ fontSize: 13, color: "var(--muted)", marginTop: 4 }}>{r.detail}</div>
              {r.issues.length > 0 && (
                <ul style={{ margin: "8px 0 0", paddingLeft: 18, fontSize: 12.5, color: "var(--text-2)", display: "flex", flexDirection: "column", gap: 3 }}>
                  {r.issues.slice(0, 20).map((issue, i) => <li key={i}>{issue}</li>)}
                  {r.issues.length > 20 && <li>…and {r.issues.length - 20} more</li>}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
