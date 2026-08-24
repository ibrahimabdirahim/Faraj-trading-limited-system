import { fmtDate } from "@/lib/format";

// Shared header block for the Statement of Account ledger (StatementLedger.tsx) — company name/
// logo, the generic "Statement of Account" title, report type, entity line (which
// supplier/branch, or "All Suppliers"/"All Branches"), statement period, currency (when scoped
// to one currency), generated date. One place so a design tweak never has to be made twice.
export default function StatementHeader({
  companyName, companyLogo, reportType, entityLine, periodLabel, currencyLabel, generatedAt,
}: {
  companyName: string; companyLogo: string; reportType: string; entityLine: string;
  periodLabel: string; currencyLabel?: string; generatedAt: Date;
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
        <div>{entityLine}</div>
        <div>Statement Period: {periodLabel}</div>
        {currencyLabel && <div>Currency: {currencyLabel}</div>}
        <div className="sub">Generated: {fmtDate(generatedAt)}</div>
      </div>
    </div>
  );
}
