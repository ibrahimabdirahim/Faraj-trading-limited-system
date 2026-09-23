import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/session";
import { getSettings } from "@/lib/settings";
import { hasPermission } from "@/lib/permissions";
import { getBranchAccess } from "@/lib/branchAccess";
import { getBranchTransferById } from "@/lib/branchTransfers";
import { fmt, fmtDate } from "@/lib/format";
import { getConfiguredTimezone, formatLocalDate, formatLocalTime } from "@/lib/timezone";
import { DOC_THEME } from "@/lib/docTheme";
import AutoPrint from "@/components/reports/AutoPrint";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

const signed = (n: number, digits = 0) => (n < 0 ? `(${fmt(Math.abs(n), digits)})` : fmt(n, digits));

// Printed "Branch to Branch Payment" document (2026-09-23) — every figure comes from the ONE
// BranchToBranchPayment row through the same loader the on-screen table reads
// (getBranchTransferById -> foldBranchGoodsBalance + computeBranchToBranchEffect); nothing here is
// typed in or recalculated. Negative balances print in accounting parentheses.
export default async function PrintBranchTransferPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/os");
  if (!(await hasPermission(user.id, "branches", "view"))) return <div style={{ padding: 40 }}><AccessDenied module="this transfer" /></div>;
  if (!(await hasPermission(user.id, "branches", "export"))) return <div style={{ padding: 40 }}><AccessDenied module="this transfer" reason="Printing requires Branches export permission." /></div>;

  const { id } = await params;
  const access = await getBranchAccess(user.id, user.roleRef?.key);
  const [t, settings, tz] = await Promise.all([getBranchTransferById(id, access), getSettings(), getConfiguredTimezone()]);
  if (!t) return <div style={{ padding: 40 }}><AccessDenied module="this transfer" reason="This transfer no longer exists, or belongs to a branch you are not assigned to." hint={false} /></div>;
  const now = new Date();
  const label = { fontSize: 9.5, fontWeight: 700, textTransform: "uppercase" as const, color: DOC_THEME.muted };
  const value = { fontSize: 13, fontWeight: 650, marginTop: 2 };

  return (
    <div data-theme="light" style={{ maxWidth: 900, margin: "0 auto", padding: "0 0 40px" }}>
      <style>{`
        @media print { .no-print { display: none !important; } @page { margin: 16mm 10mm 20mm; } body { background: #fff; } }
        body { background: #f3f5f4; }
      `}</style>
      <div className="no-print" style={{ height: 14 }} />
      <div style={{ fontFamily: "var(--sans, system-ui, sans-serif)", color: DOC_THEME.text }}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, borderBottom: `2px solid ${DOC_THEME.brand}`, paddingBottom: 14, marginBottom: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {settings.companyLogo ? <img src={settings.companyLogo} alt={settings.companyName} style={{ width: 46, height: 46, objectFit: "contain", background: DOC_THEME.bandFill, borderRadius: 8, padding: 4 }} /> : null}
            <div>
              <div style={{ fontSize: 17, fontWeight: 750 }}>{settings.companyName}</div>
              <div style={{ fontSize: 10.5, color: DOC_THEME.muted, marginTop: 2 }}>{[settings.companyAddress, settings.companyPhone, settings.companyEmail].filter(Boolean).join("  ·  ")}</div>
            </div>
          </div>
          <div style={{ textAlign: "right", fontSize: 11.5 }}>
            <div style={{ fontSize: 14.5, fontWeight: 700, marginBottom: 4 }}>Branch to Branch Payment</div>
            <div>No: <b>{t.number}</b>{t.referenceNumber ? <> · Ref: <b>{t.referenceNumber}</b></> : null}</div>
            <div>Date: <b>{fmtDate(t.date)}</b></div>
            <div>Status: <b>{t.status === "approved" ? "Approved" : "Pending"}</b></div>
          </div>
        </div>

        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12.5, marginBottom: 16 }}>
          <tbody>
            <tr><td style={{ padding: "6px 0", fontWeight: 700, textTransform: "uppercase" }}>{t.fromBranchName} bal after payment</td><td style={{ padding: "6px 0", textAlign: "right", fontFamily: "var(--mono)" }}>{signed(t.fromAfterCdf)} CDF</td><td style={{ padding: "6px 0", textAlign: "right", fontFamily: "var(--mono)" }}>{signed(t.fromAfterUsd, 2)} USD</td></tr>
            <tr><td style={{ padding: "6px 0", fontWeight: 700, textTransform: "uppercase" }}>{t.toBranchName} bal after payment</td><td style={{ padding: "6px 0", textAlign: "right", fontFamily: "var(--mono)" }}>{signed(t.toAfterCdf)} CDF</td><td style={{ padding: "6px 0", textAlign: "right", fontFamily: "var(--mono)" }}>{signed(t.toAfterUsd, 2)} USD</td></tr>
          </tbody>
        </table>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: "10px 18px", background: DOC_THEME.bandFill, border: `1px solid ${DOC_THEME.border}`, borderRadius: 10, padding: "14px 18px", marginBottom: 16 }}>
          <div><div style={label}>Branch — From</div><div style={value}>{t.fromBranchName}</div></div>
          <div><div style={label}>Branch — To</div><div style={value}>{t.toBranchName}</div></div>
          <div><div style={label}>Date</div><div style={value}>{fmtDate(t.date)}</div></div>
          <div><div style={label}>Amount Received — CDF</div><div style={value}>{fmt(t.amountCdf)}</div></div>
          <div><div style={label}>Amount Received — $</div><div style={value}>{fmt(t.amountUsd, 2)}</div></div>
          <div><div style={label}>Exchange Rate</div><div style={value}>{fmt(t.exchangeRate, 2)}</div></div>
          <div><div style={label}>Payment Method</div><div style={value}>{t.method}</div></div>
          <div><div style={label}>Recorded By</div><div style={value}>{t.createdByName}</div></div>
          <div><div style={label}>Approved By</div><div style={value}>{t.approvedByName ?? "—"}</div></div>
        </div>

        <div style={{ fontSize: 12 }}><b>Notes: </b>{t.notes || "—"}</div>

        <div style={{ display: "flex", gap: 40, marginTop: 30, flexWrap: "wrap" }}>
          {["Prepared By", "Approved By"].map((who) => (
            <div key={who} style={{ flex: 1 }}>
              <div style={{ borderBottom: `1px solid ${DOC_THEME.text}`, height: 40 }} />
              <div style={{ fontSize: 11.5, fontWeight: 650, marginTop: 6 }}>{who}</div>
              <div style={{ fontSize: 10, color: DOC_THEME.muted, marginTop: 10 }}>Date: ______________________</div>
            </div>
          ))}
        </div>
        <div style={{ marginTop: 20, paddingTop: 8, borderTop: `1px solid ${DOC_THEME.border}`, fontSize: 10.5, color: DOC_THEME.muted, display: "flex", justifyContent: "space-between" }}>
          <span>Generated by Faraj OS · {settings.companyName} · Confidential — for internal business use only</span>
          <span>{formatLocalDate(now, tz)} {formatLocalTime(now, tz, { withZone: true })}</span>
        </div>
      </div>
      <AutoPrint />
    </div>
  );
}
