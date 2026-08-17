import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/session";
import { getSettings } from "@/lib/settings";
import { getDistributionDetail } from "@/lib/distribution";
import { hasPermission } from "@/lib/permissions";
import { canExportReports } from "@/lib/permissionTypes";
import { distributionNumber, fmt, fmtDate, fmtTime } from "@/lib/format";
import { DOC_THEME } from "@/lib/docTheme";
import AutoPrint from "@/components/reports/AutoPrint";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

const STATUS_LABEL: Record<string, string> = { draft: "Draft", submitted: "Submitted", approved: "Approved", completed: "Completed", cancelled: "Cancelled" };

export default async function PrintDistributionPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!(await hasPermission(user.id, "product-distribution", "view"))) {
    return <div style={{ padding: 40 }}><AccessDenied module="this distribution" /></div>;
  }
  if (!canExportReports(user.roleRef?.key)) {
    return <div style={{ padding: 40 }}><AccessDenied module="this distribution" reason="Printing is restricted to Super Administrator and General Administrator." /></div>;
  }

  const { id } = await params;
  const [d, settings] = await Promise.all([getDistributionDetail(id), getSettings()]);
  if (!d) return <div style={{ padding: 40 }}><AccessDenied module="this distribution" reason="This distribution no longer exists." hint={false} /></div>;

  const now = new Date();

  return (
    <div data-theme="light" style={{ maxWidth: 900, margin: "0 auto", padding: "0 0 40px" }}>
      <style>{`
        @media print {
          .no-print { display: none !important; }
          @page { margin: 16mm 10mm 20mm; }
          @page { @bottom-right { content: "Page " counter(page) " of " counter(pages); font-size: 8px; color: #69766F; } }
          body { background: #fff; }
        }
        body { background: #f3f5f4; }
      `}</style>
      <div className="no-print" style={{ height: 14 }} />

      <div style={{ fontFamily: "var(--sans, system-ui, sans-serif)", color: DOC_THEME.text }}>
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 16, borderBottom: `2px solid ${DOC_THEME.brand}`, paddingBottom: 14, marginBottom: 16 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            {settings.companyLogo ? <img src={settings.companyLogo} alt={settings.companyName} style={{ width: 46, height: 46, objectFit: "contain", background: DOC_THEME.bandFill, borderRadius: 8, padding: 4 }} /> : null}
            <div>
              <div style={{ fontSize: 17, fontWeight: 750, color: DOC_THEME.text }}>{settings.companyName}</div>
              <div style={{ fontSize: 10.5, color: DOC_THEME.muted, marginTop: 2 }}>
                {[settings.companyAddress, settings.companyPhone, settings.companyEmail, settings.companyRegistrationNumber && `Reg. No: ${settings.companyRegistrationNumber}`, settings.companyTaxNumber && `Tax No: ${settings.companyTaxNumber}`].filter(Boolean).join("  ·  ")}
              </div>
            </div>
          </div>
          <div style={{ textAlign: "right", fontSize: 11.5, color: DOC_THEME.text }}>
            <div style={{ fontSize: 14.5, fontWeight: 700, marginBottom: 4 }}>Distribution Note</div>
            <div>No: <b>{distributionNumber(d.seq)}</b></div>
            <div>Date: <b>{fmtDate(d.date)}</b></div>
            <div>Status: <b>{STATUS_LABEL[d.status] ?? d.status}</b></div>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(2,1fr)", gap: "10px 18px", background: DOC_THEME.bandFill, border: `1px solid ${DOC_THEME.border}`, borderRadius: 10, padding: "14px 18px", marginBottom: 16 }}>
          <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", color: DOC_THEME.muted }}>From (Warehouse)</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{d.warehouse.name}</div></div>
          <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", color: DOC_THEME.muted }}>Created By</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{d.createdByName}</div></div>
        </div>
        <div style={{ fontSize: 11.5, color: DOC_THEME.muted, marginBottom: 10 }}>
          <b style={{ color: DOC_THEME.text }}>To:</b> {d.branchBreakdown.map((b) => b.branchName).join(", ")}
        </div>

        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead>
            <tr>
              {["Branch", "Product", "Sent", "Confirmed", "Note"].map((c, i) => (
                <th key={c} style={{ background: DOC_THEME.brand, color: "#fff", textAlign: i > 1 && i < 4 ? "right" : "left", padding: "8px 10px", fontWeight: 600, fontSize: 11 }}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {d.lines.map((l, ri) => (
              <tr key={l.id} style={{ background: ri % 2 === 1 ? DOC_THEME.bandFill : "transparent" }}>
                <td style={{ padding: "8px 10px", borderBottom: `1px solid ${DOC_THEME.border}` }}>{l.branchName}</td>
                <td style={{ padding: "8px 10px", borderBottom: `1px solid ${DOC_THEME.border}` }}>{l.productName}</td>
                <td style={{ padding: "8px 10px", textAlign: "right", borderBottom: `1px solid ${DOC_THEME.border}` }}>{fmt(l.quantitySent)} {l.unit}</td>
                <td style={{ padding: "8px 10px", textAlign: "right", borderBottom: `1px solid ${DOC_THEME.border}` }}>{l.quantityConfirmed === null ? "—" : `${fmt(l.quantityConfirmed)} ${l.unit}`}</td>
                <td style={{ padding: "8px 10px", borderBottom: `1px solid ${DOC_THEME.border}` }}>{l.note || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {d.note && <div style={{ marginTop: 16, fontSize: 12 }}><b>Notes: </b>{d.note}</div>}

        <div style={{ display: "flex", gap: 40, marginTop: 30, flexWrap: "wrap" }}>
          <div style={{ flex: 1 }}>
            <div style={{ borderBottom: `1px solid ${DOC_THEME.text}`, height: 40 }} />
            <div style={{ fontSize: 11.5, fontWeight: 650, marginTop: 6 }}>Dispatched By</div>
            <div style={{ fontSize: 10, color: DOC_THEME.muted, marginTop: 10 }}>Date: ______________________</div>
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ borderBottom: `1px solid ${DOC_THEME.text}`, height: 40 }} />
            <div style={{ fontSize: 11.5, fontWeight: 650, marginTop: 6 }}>Received By (Branch)</div>
            <div style={{ fontSize: 10, color: DOC_THEME.muted, marginTop: 10 }}>Date: ______________________</div>
          </div>
        </div>

        <div style={{ marginTop: 20, paddingTop: 8, borderTop: `1px solid ${DOC_THEME.border}`, fontSize: 10.5, color: DOC_THEME.muted, display: "flex", justifyContent: "space-between" }}>
          <span>Generated by Faraj OS · {settings.companyName} · Confidential — for internal business use only</span>
          <span>{fmtDate(now)} {fmtTime(now)}</span>
        </div>
      </div>

      <AutoPrint />
    </div>
  );
}
