"use client";
import { useState } from "react";
import Icon from "@/components/shared/Icon";
import { getDateTimeDiagnostic, type DateTimeDiagnostic } from "@/app/actions";
import { toast } from "@/lib/toast";

// TEMPORARY diagnostic panel (2026-09-16 "Live Render Date/Time Diagnostic") — read-only, never
// writes/modifies any record. See getDateTimeDiagnostic's own comment (app/actions.ts) for the
// full rationale. Meant to be removed (or folded permanently into the System Health Check above
// it on this same page) once the root cause of the reported business-date discrepancy is
// confirmed and fixed.
function Row({ label, value }: { label: string; value: string | React.ReactNode }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "6px 0", borderBottom: "1px solid var(--border)", fontSize: 12.5 }}>
      <span style={{ color: "var(--muted)" }}>{label}</span>
      <span style={{ fontWeight: 600, fontFamily: "monospace", textAlign: "right" }}>{value}</span>
    </div>
  );
}

export default function DateTimeDiagnosticPanel() {
  const [data, setData] = useState<DateTimeDiagnostic | null>(null);
  const [running, setRunning] = useState(false);

  async function run() {
    setRunning(true);
    try {
      const res = await getDateTimeDiagnostic();
      if (res.ok) setData(res.data);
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
          Date/Time diagnostic — reports server/database environment facts and one real business-date
          record, formatted both ways, to trace exactly where a date goes wrong. Read-only.
        </div>
        <button className="btn btn-primary" onClick={run} disabled={running}>
          <Icon name="history" className="ico" size={16} />{running ? "Running…" : data ? "Run again" : "Run Diagnostic"}
        </button>
      </div>

      {data && (
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div>
            <div style={{ fontWeight: 650, marginBottom: 6 }}>Environment</div>
            <Row label="NODE_ENV" value={data.nodeEnv} />
            <Row label="Running on Render" value={data.isRender ? "yes" : "no"} />
            <Row label="RENDER_GIT_COMMIT" value={data.renderGitCommit ?? "(not set)"} />
            <Row label="Node.js version" value={data.nodeVersion} />
            <Row label="Server ISO time (now)" value={data.serverIsoNow} />
            <Row label="Server ambient timezone" value={data.serverAmbientTimezone} />
            <Row label="process.env.TZ" value={data.serverTzEnv ?? "(not set)"} />
            <Row label="Configured company timezone" value={data.companyTimezone} />
          </div>

          <div>
            <div style={{ fontWeight: 650, marginBottom: 6 }}>PostgreSQL</div>
            <Row label="now()" value={data.postgresNow ?? "(query failed)"} />
            <Row label="TimeZone setting" value={data.postgresTimezone ?? "(query failed)"} />
          </div>

          <div>
            <div style={{ fontWeight: 650, marginBottom: 6 }}>Business date sample (real record)</div>
            {data.sample ? (
              <>
                <Row label="Source" value={data.sample.source} />
                <Row label="Raw stored value (ISO)" value={data.sample.rawIso} />
                <Row label="fmtDate(raw) — affected-page style" value={data.sample.viaFmtDate} />
                <Row label="fmtDateInput(raw)" value={data.sample.viaFmtDateInput} />
                <Row label="formatLocalDate(raw, companyTz) — Audit Log style" value={data.sample.viaAuditLogStyleFormatLocalDate} />
              </>
            ) : (
              <div style={{ fontSize: 12.5, color: "var(--muted)" }}>No Purchase/Dispatch/Expense record exists yet to sample.</div>
            )}
          </div>

          <div>
            <div style={{ fontWeight: 650, marginBottom: 6 }}>Audit Log sample (real record)</div>
            {data.auditLogSample ? (
              <>
                <Row label="Source" value={data.auditLogSample.source} />
                <Row label="Raw createdAt (ISO)" value={data.auditLogSample.rawIso} />
                <Row label="formatLocalDateTime(raw, companyTz)" value={data.auditLogSample.viaFormatLocalDateTime} />
              </>
            ) : (
              <div style={{ fontSize: 12.5, color: "var(--muted)" }}>No AuditLog row exists yet to sample.</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
