"use client";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Bar, BarChart, CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import Icon from "@/components/shared/Icon";
import SummaryCard from "@/components/shared/SummaryCard";
import ExportToolbar from "@/components/shared/ExportToolbar";
import EntityFilter from "@/components/shared/EntityFilter";
import { activityText } from "@/components/users/Presence";
import { formatLocalDate, formatLocalTime } from "@/lib/timezone";
import { durationText, INACTIVE_DAY_CHOICES, USAGE_PERIODS, type UsageRange } from "@/lib/usageConfig";
import { getLoginHistoryExport, getSessionHistoryExport } from "@/app/usageActions";
import type { UsageDashboard as Data, SecurityEvent, UserUsage } from "@/lib/usageAnalytics";

type Security = { events: SecurityEvent[]; repeated: { account: string; attempts: number; lastAt: Date }[]; locked: { id: string; name: string; lockedAt: Date | null; reason: string }[]; truncated: boolean };

const num = (n: number) => n.toLocaleString("en-US");
const profileHref = (id: string) => `/audit-log/users/${id}`;

function Section({ id, title, note, tools, children, open = true }: { id: string; title: string; note?: string; tools?: ReactNode; children: ReactNode; open?: boolean }) {
  return (
    <details id={id} className="card" open={open} style={{ padding: 16, marginBottom: 16, minWidth: 0 }}>
      <summary style={{ cursor: "pointer", fontWeight: 650, fontSize: 14.5 }}>{title}</summary>
      {note && <p className="t-sub" style={{ margin: "6px 0 0", fontSize: 12 }}>{note}</p>}
      {tools && <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10, alignItems: "center" }}>{tools}</div>}
      <div style={{ marginTop: 10 }}>{children}</div>
    </details>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="t-sub" style={{ padding: 12 }}>{children}</p>;

function Ranking({ id, title, note, users, mode, rangeText, tz }: { id: string; title: string; note: string; users: UserUsage[]; mode: "actions" | "logins"; rangeText: string; tz: string }) {
  const [top, setTop] = useState(5);
  const [ascending, setAscending] = useState(false);
  const ranked = users.filter((u) => (mode === "actions" ? u.actions > 0 : u.logins + u.failedLogins > 0))
    .sort((a, b) => (mode === "actions" ? b.actions - a.actions : b.logins - a.logins) || a.name.localeCompare(b.name))
    .map((u, i) => ({ ...u, rank: i + 1 }));
  const ordered = ascending ? [...ranked].reverse() : ranked;
  const shown = top ? ordered.slice(0, top) : ordered;
  const when = (d: Date | null) => (d ? `${formatLocalDate(d, tz)} ${formatLocalTime(d, tz)}` : "—");
  const columns = mode === "actions" ? ["Rank", "User", "Role", "Branch", "Total Actions", "Last Active"] : ["Rank", "User", "Role", "Branch", "Successful Logins", "Failed Attempts", "Last Login", "Average Session"];
  const rows = ordered.map((u) => (mode === "actions" ? [u.rank, u.name, u.role, u.branch, u.actions, when(u.lastActiveAt)] : [u.rank, u.name, u.role, u.branch, u.logins, u.failedLogins, when(u.lastLoginAt), durationText(u.avgSessionMs)]));
  return (
    <Section id={id} title={title} note={`${note} ${rangeText}`} tools={<>
      {[5, 10, 0].map((n) => <button key={n} type="button" className={`btn${top === n ? " btn-primary" : ""}`} onClick={() => setTop(n)}>{n ? `Top ${n}` : "All Users"}</button>)}
      {rows.length > 0 && <ExportToolbar filename={mode === "actions" ? "most-active-users" : "login-frequency"} title={`${title} — ${rangeText}`} columns={columns} rows={rows} formats={["csv", "excel", "pdf"]} />}
    </>}>
      {shown.length === 0 ? <Empty>Nothing recorded in this period.</Empty> : (
        <div className="table-wrap"><table>
          <thead><tr>{columns.map((c) => (
            <th key={c}>{c === "Total Actions" || c === "Successful Logins" ? <button type="button" onClick={() => setAscending((a) => !a)} style={{ background: "none", border: 0, padding: 0, font: "inherit", color: "inherit", cursor: "pointer" }}>{c} {ascending ? "↑" : "↓"}</button> : c}</th>
          ))}</tr></thead>
          <tbody>{shown.map((u) => (
            <tr key={u.id}>
              <td>{u.rank}</td><td className="t-name"><Link href={profileHref(u.id)}>{u.name}</Link></td><td className="t-sub">{u.role}</td><td className="t-sub">{u.branch}</td>
              {mode === "actions"
                ? <><td className="num">{num(u.actions)}</td><td className="t-sub">{activityText(u.lastActiveAt)}</td></>
                : <><td className="num">{num(u.logins)}</td><td className="num">{num(u.failedLogins)}</td><td className="t-sub">{activityText(u.lastLoginAt)}</td><td className="t-sub">{durationText(u.avgSessionMs)}</td></>}
            </tr>
          ))}</tbody>
        </table></div>
      )}
    </Section>
  );
}

const TRENDS = [
  { key: "logins", label: "Daily logins" }, { key: "activeUsers", label: "Daily active users" }, { key: "actions", label: "Daily recorded actions" }, { key: "avgSessionMinutes", label: "Average session (minutes)" },
] as const;

export default function UsageDashboard({ data, security, range, tz }: { data: Data; security: Security; range: UsageRange; tz: string }) {
  const router = useRouter(), pathname = usePathname(), params = useSearchParams();
  const [trend, setTrend] = useState<(typeof TRENDS)[number]["key"]>("logins");
  const [type, setType] = useState("all");
  const [who, setWho] = useState("all");
  const set = (entries: Record<string, string>) => {
    const next = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(entries)) { if (v) next.set(k, v); else next.delete(k); }
    router.replace(`${pathname}?${next.toString()}`, { scroll: false });
  };
  const rangeText = range.from === range.to ? `Period: ${range.from}.` : `Period: ${range.from} to ${range.to}.`;
  const { cards } = data;
  const card = (icon: string, label: string, value: number, href: string, sub: string) => (
    <SummaryCard icon={<Icon name={icon} size={17} />} iconBg="var(--brand-soft)" iconColor="var(--brand)" label={label} href={href}>
      <div className="kpi-val">{num(value)}</div><div className="t-sub" style={{ fontSize: 11.5, marginTop: 4 }}>{sub}</div>
    </SummaryCard>
  );
  const events = security.events.filter((e) => (type === "all" || e.type === type) && (who === "all" || e.userId === who));
  const eventRows = events.map((e) => [`${formatLocalDate(e.at, tz)} ${formatLocalTime(e.at, tz, { withZone: true })}`, e.type, e.user, e.by, e.detail]);
  const hasSessions = data.days.some((d) => d.avgSessionMinutes !== null);

  return (
    <div style={{ marginBottom: 24 }}>
      <h2 style={{ fontSize: 17, margin: "0 0 10px" }}>System Usage Overview</h2>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 12, marginBottom: 14 }}>
        {card("users", "Total Users", cards.totalUsers, "/users", "Registered accounts")}
        {card("eye", "Currently Online", cards.online, "/users?online=online", "Users with a live session")}
        {card("check", "Active Today", cards.activeToday, "/audit-log?up=today#frequent-logins", "Users who signed in today")}
        {card("history", "Total Logins Today", cards.loginsToday, "/audit-log?up=today#frequent-logins", "Successful sign-ins")}
        {card("history", "Total Actions Today", cards.actionsToday, `/audit-log?from=${data.today}&to=${data.today}#audit-entries`, "Excludes sign-in and sign-out")}
        {card("alert", "Inactive Users", cards.inactive, `/users?online=inactive&days=${cards.inactiveDays}`, `No activity in ${cards.inactiveDays} days`)}
      </div>

      <div className="card" style={{ padding: 14, marginBottom: 16, display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
        <div className="fg"><label className="field-label" htmlFor="usage-period">Usage period</label>
          <select id="usage-period" className="field" value={range.period} onChange={(e) => set({ up: e.target.value, ufrom: e.target.value === "custom" ? range.from : "", uto: e.target.value === "custom" ? range.to : "" })}>
            {USAGE_PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select></div>
        {range.period === "custom" && <>
          <div className="fg"><label className="field-label">From</label><input type="date" className="field" value={range.from} max={range.to} onChange={(e) => e.target.value && set({ ufrom: e.target.value, uto: range.to })} /></div>
          <div className="fg"><label className="field-label">To</label><input type="date" className="field" value={range.to} min={range.from} onChange={(e) => e.target.value && set({ ufrom: range.from, uto: e.target.value })} /></div>
        </>}
        <div className="fg"><label className="field-label" htmlFor="usage-idle">Inactive after</label>
          <select id="usage-idle" className="field" value={cards.inactiveDays} onChange={(e) => set({ idle: e.target.value })}>
            {INACTIVE_DAY_CHOICES.map((d) => <option key={d} value={d}>{d} days</option>)}
          </select></div>
        <ExportToolbar filename="login-history" title={`Login History — ${rangeText}`} columns={["When", "User", "Result", "Detail"]} rows={[]} fetchRows={() => getLoginHistoryExport(range.from, range.to)} formats={["excel"]} singleLabel="Login history (Excel)" />
        <ExportToolbar filename="session-history" title={`Session History — ${rangeText}`} columns={["User", "Signed in", "Last activity", "Ended", "How it ended", "Duration"]} rows={[]} fetchRows={() => getSessionHistoryExport(range.from, range.to)} formats={["excel"]} singleLabel="Session history (Excel)" />
      </div>
      <p className="t-sub" style={{ margin: "-8px 0 14px", fontSize: 12 }}>
        {data.trackingSince ? `Session tracking began on ${formatLocalDate(data.trackingSince, tz)}. Online status and session length are not available for earlier dates.` : "No sessions have been tracked yet. Session length shows “Not available” until people sign in."}
      </p>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 520px), 1fr))", gap: 16 }}>
        <Ranking id="most-active" title="Most Active Users" note="Ranked by recorded actions, not by how often they sign in." users={data.users} mode="actions" rangeText={rangeText} tz={tz} />
        <Ranking id="frequent-logins" title="Most Frequent Logins" note="Ranked by successful sign-ins." users={data.users} mode="logins" rangeText={rangeText} tz={tz} />

        <Section id="usage-trends" title="System Usage Trends" note={rangeText} tools={TRENDS.map((t) => <button key={t.key} type="button" className={`btn${trend === t.key ? " btn-primary" : ""}`} onClick={() => setTrend(t.key)}>{t.label}</button>)}>
          {trend === "avgSessionMinutes" && !hasSessions ? <Empty>Not available: no finished sessions were recorded in this period.</Empty> : (
            <ResponsiveContainer width="100%" height={230}>
              <LineChart data={data.days} margin={{ left: -12, right: 8, top: 8 }}>
                <CartesianGrid stroke="var(--border)" vertical={false} />
                <XAxis dataKey="day" tick={{ fontSize: 11, fill: "var(--muted)" }} tickFormatter={(d: string) => d.slice(5)} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "var(--muted)" }} />
                <Tooltip />
                <Line type="monotone" dataKey={trend} name={TRENDS.find((t) => t.key === trend)!.label} stroke="var(--brand)" strokeWidth={2.2} dot={data.days.length < 32} />
              </LineChart>
            </ResponsiveContainer>
          )}
        </Section>

        <Section id="peak-hours" title="Peak Usage Hours" note={`Recorded actions by hour of day (${tz}). ${rangeText}`}>
          {data.hours.every((h) => h.actions === 0) ? <Empty>Nothing recorded in this period.</Empty> : (
            <ResponsiveContainer width="100%" height={230}>
              <BarChart data={data.hours} margin={{ left: -12, right: 8, top: 8 }}>
                <CartesianGrid stroke="var(--border)" vertical={false} />
                <XAxis dataKey="hour" tick={{ fontSize: 11, fill: "var(--muted)" }} tickFormatter={(h: number) => `${String(h).padStart(2, "0")}h`} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "var(--muted)" }} />
                <Tooltip />
                <Bar dataKey="actions" name="Actions" fill="var(--brand)" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          )}
        </Section>

        <Section id="by-branch" title="Activity by Branch" note={`Counted by the branch recorded on each action, not by where a user is assigned. Sign-ins and sessions carry no branch. ${rangeText}`}
          tools={<ExportToolbar filename="branch-usage" title={`Branch Usage — ${rangeText}`} columns={["Branch", "Assigned Users", "Unique Active Users", "Recorded Actions", "Logins", "Average Session"]} rows={data.branches.map((b) => [b.branch, b.assignedUsers ?? "—", b.activeUsers, b.actions, "Not recorded", "Not recorded"])} formats={["csv", "excel", "pdf"]} />}>
          <div className="table-wrap"><table>
            <thead><tr><th>Branch</th><th>Assigned users</th><th>Unique active users</th><th>Recorded actions</th><th>Logins</th><th>Average session</th></tr></thead>
            <tbody>{data.branches.map((b) => <tr key={b.branch}><td className="t-name">{b.branch}</td><td className="num">{b.assignedUsers ?? "—"}</td><td className="num">{num(b.activeUsers)}</td><td className="num">{num(b.actions)}</td><td className="t-sub">Not recorded</td><td className="t-sub">Not recorded</td></tr>)}</tbody>
          </table></div>
        </Section>

        <Section id="by-role" title="Activity by Role" note={`Actions use the role held at the time; users, logins and sessions use the current role. ${rangeText}`}
          tools={<ExportToolbar filename="role-usage" title={`Role Usage — ${rangeText}`} columns={["Role", "Users", "Active Users", "Logins", "Actions", "Average Session"]} rows={data.roles.map((r) => [r.role, r.users, r.activeUsers, r.logins, r.actions, durationText(r.avgSessionMs)])} formats={["csv", "excel", "pdf"]} />}>
          <div className="table-wrap"><table>
            <thead><tr><th>Role</th><th>Users</th><th>Active users</th><th>Logins</th><th>Actions</th><th>Average session</th></tr></thead>
            <tbody>{data.roles.map((r) => <tr key={r.role}><td className="t-name">{r.role}</td><td className="num">{r.users}</td><td className="num">{r.activeUsers}</td><td className="num">{num(r.logins)}</td><td className="num">{num(r.actions)}</td><td className="t-sub">{durationText(r.avgSessionMs)}</td></tr>)}</tbody>
          </table></div>
        </Section>
      </div>

      <Section id="security" title="Security Activity" note={rangeText} tools={<>
        <EntityFilter value={type} onChange={setType} allLabel="All event types" options={[...new Set(security.events.map((e) => e.type))].map((t) => ({ value: t, label: t }))} />
        <EntityFilter value={who} onChange={setWho} allLabel="All users" options={data.users.map((u) => ({ value: u.id, label: u.name }))} />
        {eventRows.length > 0 && <ExportToolbar filename="security-activity" title={`Security Activity — ${rangeText}`} columns={["When", "Event", "Account", "Done by", "Detail"]} rows={eventRows} formats={["csv", "excel", "pdf"]} />}
      </>}>
        {security.repeated.length > 0 && <p style={{ fontSize: 12.5, marginBottom: 8 }}><b>Repeated failed logins:</b> {security.repeated.map((r) => `${r.account} (${r.attempts})`).join(", ")}</p>}
        {security.locked.length > 0 && <p style={{ fontSize: 12.5, marginBottom: 8 }}><b>Locked accounts now:</b> {security.locked.map((u) => `${u.name}${u.reason ? ` — ${u.reason}` : ""}`).join("; ")}</p>}
        {events.length === 0 ? <Empty>No security events match.</Empty> : (
          <div className="table-wrap" style={{ maxHeight: 340, overflow: "auto" }}><table>
            <thead><tr><th>When</th><th>Event</th><th>Account</th><th>Done by</th><th>Detail</th></tr></thead>
            <tbody>{events.slice(0, 100).map((e) => (
              <tr key={e.id}><td className="t-sub" style={{ whiteSpace: "nowrap" }}>{formatLocalDate(e.at, tz)} {formatLocalTime(e.at, tz)}</td><td>{e.type}</td>
                <td className="t-name">{e.userId ? <Link href={profileHref(e.userId)}>{e.user}</Link> : e.user}</td><td className="t-sub">{e.by}</td><td className="t-sub">{e.detail}</td></tr>
            ))}</tbody>
          </table></div>
        )}
        {events.length > 100 && <p className="t-sub" style={{ fontSize: 12, marginTop: 6 }}>Showing the newest 100 of {num(events.length)}. Export for the rest.</p>}
        {security.truncated && <p className="t-sub" style={{ fontSize: 12 }}>This period has more events than can be listed; choose a shorter period.</p>}
      </Section>
    </div>
  );
}
