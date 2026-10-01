import { formatLocalDate } from "@/lib/timezone";

// Shared header block for the Statement of Account ledger (StatementLedger.tsx) — company name/
// logo, the generic "Statement of Account" title, report type, entity line (which
// supplier/branch, or "All Suppliers"/"All Branches"), statement period, currency (when scoped
// to one currency), generated date. One place so a design tweak never has to be made twice.
export default function StatementHeader({
  companyName, companyLogo, reportType, entityLine, periodLabel, currencyLine, viewLine, generatedAt, tz,
}: {
  companyName: string; companyLogo: string; reportType: string; entityLine: string;
  periodLabel: string; currencyLine?: string; viewLine?: string; generatedAt: Date; tz: string;
}) {
  return (
    <div className="statement-head">
      <div className="statement-head-top">
        {companyLogo && <img src={companyLogo} alt="" className="statement-logo" />}
        <div>
          <div className="statement-company">{companyName}</div>
          <div className="statement-tagline">Business Operating System</div>
        </div>
      </div>
      <div className="statement-title">Statement of Account</div>
      <div className="statement-meta">
        <div>Report Type: {reportType}</div>
        {viewLine && <div>View: {viewLine}</div>}
        <div>{entityLine}</div>
        <div>Statement Period: {periodLabel}</div>
        {currencyLine && <div>{currencyLine}</div>}
        <div className="sub">Generated: {formatLocalDate(generatedAt, tz)}</div>
      </div>
    </div>
  );
}
