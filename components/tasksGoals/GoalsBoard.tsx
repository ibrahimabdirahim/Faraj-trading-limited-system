"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import SummaryCard from "@/components/shared/SummaryCard";
import EmptyState from "@/components/shared/EmptyState";
import { fmt, fmtDate } from "@/lib/format";
import { GOAL_STATUS_LABELS, normalizeGoalCategory, isGoalOverdue, type GoalRow } from "@/lib/goalTypes";
import { GOAL_CATEGORY_META } from "./goalCategoryMeta";
import CreateGoalWizard from "./CreateGoalWizard";
import GoalCategoryPanel from "./GoalCategoryPanel";
import GoalDonutSummary from "./GoalDonutSummary";
import UpcomingDeadlines from "./UpcomingDeadlines";

const STATUS_FILTERS = [
  { value: "all", label: "All" }, { value: "active", label: "Active" }, { value: "at-risk", label: "At Risk" },
  { value: "overdue", label: "Overdue" }, { value: "achieved", label: "Achieved" }, { value: "completed", label: "Completed" },
];
const STATUS_TAG: Record<string, string> = {
  not_started: "tag brand", in_progress: "tag brand", on_track: "tag good", at_risk: "tag warn", achieved: "tag good", closed: "tag neutral",
};

// The executive Business Goals dashboard: 5 KPI cards, a category filter panel (left), a status
// filter row + Create Goal, goal cards linking to the real detail page (no more modal — see
// GoalDetailView), and a bottom insight row (donut + upcoming deadlines). All filtering here is
// client-side over the already branch-scoped list the server passed in — never a second,
// unscoped query — so a restricted user's category/status filters can never surface a goal
// outside their branch access.
export default function GoalsBoard({
  goals, users, branches, canCreate, tz,
}: {
  goals: GoalRow[]; users: { id: string; name: string; roleName: string }[]; branches: { id: string; name: string }[];
  canCreate: boolean; tz: string;
}) {
  const [statusFilter, setStatusFilter] = useState("all");
  const [category, setCategory] = useState<string | null>(null);

  const kpis = useMemo(() => ({
    total: goals.length,
    active: goals.filter((g) => !["achieved", "closed"].includes(g.status) && !isGoalOverdue(g, tz)).length,
    atRisk: goals.filter((g) => g.status === "at_risk").length,
    achieved: goals.filter((g) => g.status === "achieved").length,
    overdue: goals.filter((g) => isGoalOverdue(g, tz)).length,
  }), [goals, tz]);

  const byCategory = useMemo(
    () => (category ? goals.filter((g) => normalizeGoalCategory(g.category) === category) : goals),
    [goals, category],
  );

  const filtered = useMemo(() => byCategory.filter((g) => {
    if (statusFilter === "active") return !["achieved", "closed"].includes(g.status) && !isGoalOverdue(g, tz);
    if (statusFilter === "at-risk") return g.status === "at_risk";
    if (statusFilter === "overdue") return isGoalOverdue(g, tz);
    if (statusFilter === "achieved") return g.status === "achieved";
    if (statusFilter === "completed") return g.status === "closed";
    return true;
  }), [byCategory, statusFilter, tz]);

  return (
    <>
      <div className="goal-kpi-grid">
        <SummaryCard icon={<Icon name="trophy" size={16} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label="Total Goals">
          <div className="kpi-val num">{kpis.total}</div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="trendUp" size={16} />} iconBg="var(--info-soft)" iconColor="var(--info)" label="Active Goals">
          <div className="kpi-val num">{kpis.active}</div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="alert" size={16} />} iconBg="var(--warn-soft)" iconColor="var(--warn)" label="At Risk">
          <div className="kpi-val num">{kpis.atRisk}</div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="checkCircle" size={16} />} iconBg="var(--good-soft)" iconColor="var(--good)" label="Achieved">
          <div className="kpi-val num">{kpis.achieved}</div>
        </SummaryCard>
        <SummaryCard icon={<Icon name="history" size={16} />} iconBg="var(--crit-soft)" iconColor="var(--crit)" label="Overdue">
          <div className="kpi-val num">{kpis.overdue}</div>
        </SummaryCard>
      </div>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16, alignItems: "center" }}>
        {STATUS_FILTERS.map((f) => (
          <button key={f.value} className={`btn ${statusFilter === f.value ? "btn-primary" : ""}`} style={{ padding: "6px 12px", fontSize: 12.5 }} onClick={() => setStatusFilter(f.value)}>{f.label}</button>
        ))}
        <div className="spacer" />
        {canCreate && <CreateGoalWizard users={users} branches={branches} />}
      </div>

      <div className="goal-layout">
        <GoalCategoryPanel goals={goals} selected={category} onSelect={setCategory} />

        <div>
          {filtered.length === 0 ? (
            <EmptyState icon="trophy" title="No goals match this view" description="Try a different filter or category, or create a new goal." />
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", gap: 14 }}>
              {filtered.map((g) => {
                const meta = GOAL_CATEGORY_META[normalizeGoalCategory(g.category)];
                const overdue = isGoalOverdue(g, tz);
                const CatIcon = meta.icon;
                return (
                  <Link key={g.id} href={`/tasks-goals/goals/${g.id}`} className="card hover-lift" style={{ padding: 18, display: "block", color: "inherit", textDecoration: "none" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 8 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                        <span style={{ width: 28, height: 28, borderRadius: 8, display: "grid", placeItems: "center", flex: "none", background: meta.softColor, color: meta.color }}><CatIcon size={14} /></span>
                        <div style={{ fontWeight: 650, fontSize: 14, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{g.name}</div>
                      </div>
                      <span className={overdue ? "tag crit" : STATUS_TAG[g.status]}>{overdue ? "Overdue" : (GOAL_STATUS_LABELS[g.status as keyof typeof GOAL_STATUS_LABELS] ?? g.status)}</span>
                    </div>
                    <div style={{ fontSize: 11.5, color: "var(--muted)", marginTop: 6 }}>{meta.label} · {g.scope === "branch" ? g.branchName ?? "Branch" : "Company"}</div>

                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12.5, marginTop: 14 }}>
                      <span>Current: <b className="num">{fmt(g.currentValue)}{g.currency ? ` ${g.currency}` : ""}</b></span>
                      <span>Target: <b className="num">{fmt(g.targetValue)}{g.currency ? ` ${g.currency}` : ""}</b></span>
                    </div>
                    <div style={{ marginTop: 8, height: 8, borderRadius: 20, background: "var(--surface-2)", overflow: "hidden" }}>
                      <div className="bc-progress-fill" style={{ width: `${g.progressPct}%`, height: "100%" }} />
                    </div>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: 11.5, color: "var(--muted)", marginTop: 6 }}>
                      <span className="num">{g.progressPct}%</span>
                      <span>Deadline: {fmtDate(g.targetDate)}</span>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}

          <div className="goal-insight-row">
            <GoalDonutSummary goals={goals} tz={tz} />
            <UpcomingDeadlines goals={goals} tz={tz} />
          </div>
        </div>
      </div>
    </>
  );
}
