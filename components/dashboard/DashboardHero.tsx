import LiveClock from "./LiveClock";

function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? fullName;
}

// One-screen Dashboard redesign (2026-09-16) — compact 3-line title block only (company name,
// greeting, date/time); the previous "Reports Submitted Today" progress widget is dropped from
// here to keep this row short enough to sit beside the period filter on one line (see
// .dash-title-row, app/globals.css). That figure isn't lost — it's the exact same
// submitted/totalBranches pair Smart Alerts' own "Daily Reports Missing" line already surfaces
// (lib/smartAlerts.ts), so nothing here duplicates or removes real business information, it just
// stops showing it twice.
export default function DashboardHero({
  companyName, userName, greeting, dateLabel, tz,
}: {
  companyName: string; userName: string; greeting: string; dateLabel: string; tz: string;
}) {
  return (
    <div className="dash-greet fade-in-up">
      <div className="dash-greet-eyebrow">{companyName}</div>
      <div className="dash-greet-title">{greeting}, {firstName(userName)} 👋</div>
      <div className="dash-greet-sub">{dateLabel} · <LiveClock tz={tz} /></div>
    </div>
  );
}
