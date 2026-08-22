import Icon from "@/components/shared/Icon";

export type RiskGroup = { level: "High" | "Medium" | "Low"; count: number; branchNames: string[] };

const TONE: Record<RiskGroup["level"], { bg: string; fg: string }> = {
  High: { bg: "var(--crit-soft)", fg: "var(--crit)" },
  Medium: { bg: "var(--warn-soft)", fg: "var(--warn)" },
  Low: { bg: "var(--good-soft)", fg: "var(--good)" },
};

// Reuses getBranchMetrics' existing 0-100 health score (already shown elsewhere as "Excellent /
// Healthy / At risk") — relabeled High/Medium/Low per the spec, same thresholds, not a new
// risk calculation.
export default function BranchRiskPanel({ groups }: { groups: RiskGroup[] }) {
  const total = groups.reduce((a, g) => a + g.count, 0);
  return (
    <div className="report-chart-card compact">
      <div className="report-section-title"><Icon name="alert" size={13} />Branch Risk</div>
      <div style={{ display: "flex", flexDirection: "column", gap: 8, flex: 1, justifyContent: "center" }}>
        {groups.map((g) => {
          const tone = TONE[g.level];
          const pct = total > 0 ? (g.count / total) * 100 : 0;
          return (
            <div key={g.level}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 3 }}>
                <span style={{ display: "inline-flex", alignItems: "center", gap: 6, fontSize: 11.5, fontWeight: 650, color: "var(--text)" }}>
                  <span style={{ width: 7, height: 7, borderRadius: 2, background: tone.fg, display: "inline-block" }} />
                  {g.level}
                </span>
                <span className="num" style={{ fontSize: 12.5, fontWeight: 750 }}>{g.count}</span>
              </div>
              <div style={{ height: 5, borderRadius: 3, background: "var(--surface-2)", overflow: "hidden" }}>
                <div style={{ height: "100%", width: `${pct}%`, background: tone.fg, borderRadius: 3, transition: "width .2s" }} />
              </div>
              {g.branchNames.length > 0 && (
                <div style={{ fontSize: 9.5, color: "var(--muted)", marginTop: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {g.branchNames.slice(0, 3).join(", ")}{g.branchNames.length > 3 ? ` +${g.branchNames.length - 3} more` : ""}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
