import { redirect } from "next/navigation";
import { lineTransportPerUnit } from "@/lib/lineTransport";
import { getCurrentUser } from "@/lib/session";
import { getSettings } from "@/lib/settings";
import { getDeclarerDispatchDetail } from "@/lib/declarers";
import { getCurrentExchangeRate } from "@/lib/currencySettlement";
import { declarerDispatchTotals, formatMoneyByCurrency } from "@/lib/declarerDispatchTotals";
import { hasPermission } from "@/lib/permissions";
import { fmtDate, fmt, unitMoney, money, declarerDispatchNumber } from "@/lib/format";
import { getConfiguredTimezone, formatLocalDate, formatLocalTime } from "@/lib/timezone";
import { DOC_THEME } from "@/lib/docTheme";
import AutoPrint from "@/components/reports/AutoPrint";
import AccessDenied from "@/components/shared/AccessDenied";

export const dynamic = "force-dynamic";

// Printable Declarer Dispatch document (2026-09-14 "add driver to declarer dispatch", §12) —
// same single-record document architecture as app/print/expense/[id]/page.tsx (shared DOC_THEME,
// AutoPrint), not the generic multi-row report printer (app/print/[type]/page.tsx is for
// getReportTable-driven reports, a different shape entirely). Every figure here comes straight
// from getDeclarerDispatchDetail (lib/declarers.ts) — no second valuation computed for print.
export default async function PrintDeclarerDispatchPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/os");
  if (!(await hasPermission(user.id, "inventory", "view"))) {
    return <div style={{ padding: 40 }}><AccessDenied module="this dispatch" /></div>;
  }

  const { id } = await params;
  const [d, settings, tz, currentRateRow] = await Promise.all([getDeclarerDispatchDetail(id), getSettings(), getConfiguredTimezone(), getCurrentExchangeRate()]);
  if (!d) return <div style={{ padding: 40 }}><AccessDenied module="this dispatch" reason="This dispatch no longer exists." hint={false} /></div>;

  // Goods Value / Transport / Dispatch Total — the ONE saved-dispatch read model the list and the
  // detail modal use (lib/declarerDispatchTotals.ts), at the rate captured on the dispatch at approval.
  const totals = declarerDispatchTotals(d, currentRateRow?.rate ?? null);
  const goodsLabel = formatMoneyByCurrency(totals.goods, money);
  const totalQuantity = d.lines.reduce((a, l) => a + l.quantity, 0);
  // Per-line transport (stored line amounts) — printed as per unit (amount ÷ qty) and line total
  // only when the dispatch actually carries transport; historical dispatches without it are unchanged.
  const hasTransport = d.lines.some((l) => l.transportCost > 0);
  const transportCur = (d.transportCurrency ?? "CDF") as "CDF" | "USD";
  const transportTotal = d.lines.reduce((a, l) => a + l.transportCost, 0);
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
            <div style={{ fontSize: 14.5, fontWeight: 700, marginBottom: 4 }}>Declarer Dispatch</div>
            <div>No: <b>{declarerDispatchNumber(d.seq)}</b></div>
            <div>Declarer: <b>{d.declarerName}</b></div>
            <div>Status: <b>{d.status === "approved" ? "Approved" : "Pending"}</b></div>
          </div>
        </div>

        <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: "10px 18px", background: DOC_THEME.bandFill, border: `1px solid ${DOC_THEME.border}`, borderRadius: 10, padding: "14px 18px", marginBottom: 16 }}>
          <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", color: DOC_THEME.muted }}>Driver Name</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{d.driverName || "Not specified"}</div></div>
          <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", color: DOC_THEME.muted }}>Phone No.</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{d.driverNo || "—"}</div></div>
          <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", color: DOC_THEME.muted }}>Advance</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{d.advanceAmount > 0 ? money(d.advanceAmount, d.advanceCurrency as "CDF" | "USD") : "—"}</div></div>
          <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", color: DOC_THEME.muted }}>Dispatched Date</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{fmtDate(d.date)}</div></div>
          <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", color: DOC_THEME.muted }}>Arrival Date</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{d.arrivalDate ? fmtDate(d.arrivalDate) : "—"}</div></div>
          <div><div style={{ fontSize: 9.5, fontWeight: 700, textTransform: "uppercase", color: DOC_THEME.muted }}>Reference</div><div style={{ fontSize: 13, fontWeight: 650, marginTop: 2 }}>{d.reference || "—"}</div></div>
        </div>

        <div style={{ fontSize: 11, fontWeight: 700, color: DOC_THEME.muted, letterSpacing: ".04em", marginBottom: 6 }}>GOODS</div>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead>
            <tr style={{ borderBottom: `2px solid ${DOC_THEME.border}`, textAlign: "left" }}>
              <th style={{ padding: "6px 4px" }}>Product</th>
              <th style={{ padding: "6px 4px", textAlign: "right" }}>Qty</th>
              <th style={{ padding: "6px 4px", textAlign: "right" }}>Unit Cost</th>
              <th style={{ padding: "6px 4px", textAlign: "right" }}>Value</th>
              {hasTransport && <th style={{ padding: "6px 4px", textAlign: "right" }}>Transport / Unit</th>}
              {hasTransport && <th style={{ padding: "6px 4px", textAlign: "right" }}>Transport</th>}
            </tr>
          </thead>
          <tbody>
            {d.lines.map((l, i) => (
              <tr key={i} style={{ borderBottom: `1px solid ${DOC_THEME.border}` }}>
                <td style={{ padding: "6px 4px" }}>{l.productName}</td>
                <td style={{ padding: "6px 4px", textAlign: "right" }}>{fmt(l.quantity)}</td>
                <td style={{ padding: "6px 4px", textAlign: "right" }}>{unitMoney(l.unitCost, l.currency as "CDF" | "USD")}</td>
                <td style={{ padding: "6px 4px", textAlign: "right" }}>{money(l.value, l.currency as "CDF" | "USD")}</td>
                {hasTransport && <td style={{ padding: "6px 4px", textAlign: "right" }}>{l.transportCost > 0 && l.quantity > 0 ? unitMoney(lineTransportPerUnit(l.transportCost, l.quantity), transportCur) : "—"}</td>}
                {hasTransport && <td style={{ padding: "6px 4px", textAlign: "right" }}>{l.transportCost > 0 ? money(l.transportCost, transportCur) : "—"}</td>}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr style={{ borderTop: `2px solid ${DOC_THEME.brand}`, fontWeight: 700 }}>
              <td style={{ padding: "8px 4px" }}>TOTAL</td>
              <td style={{ padding: "8px 4px", textAlign: "right" }}>{fmt(totalQuantity)} Units</td>
              <td style={{ padding: "8px 4px" }}></td>
              <td style={{ padding: "8px 4px", textAlign: "right" }}>{goodsLabel}</td>
              {hasTransport && <td style={{ padding: "8px 4px" }}></td>}
              {hasTransport && <td style={{ padding: "8px 4px", textAlign: "right" }}>{money(transportTotal, transportCur)}</td>}
            </tr>
          </tfoot>
        </table>

        <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 14 }}>
          <table style={{ width: 320, borderCollapse: "collapse", fontSize: 12 }}>
            <tbody>
              <tr><td style={{ padding: "5px 4px", color: DOC_THEME.muted }}>Goods Value</td><td style={{ padding: "5px 4px", textAlign: "right", fontWeight: 650 }}>{goodsLabel}</td></tr>
              <tr><td style={{ padding: "5px 4px", color: DOC_THEME.muted }}>+ Transport</td><td style={{ padding: "5px 4px", textAlign: "right", fontWeight: 650 }}>{totals.transport ? money(totals.transport.amount, totals.transport.currency) : "—"}</td></tr>
              <tr style={{ borderTop: `2px solid ${DOC_THEME.brand}` }}><td style={{ padding: "7px 4px", fontWeight: 700 }}>= Dispatch Total</td><td style={{ padding: "7px 4px", textAlign: "right", fontWeight: 750 }}>{totals.total ? formatMoneyByCurrency(totals.total, money) : "—"}</td></tr>
            </tbody>
          </table>
        </div>
        {totals.transport && totals.rate && (
          <div style={{ textAlign: "right", fontSize: 10.5, color: DOC_THEME.muted, marginTop: 2 }}>
            {totals.total
              ? `Transport expressed in the goods currency at ${fmt(totals.rate.value)} FC/$ (${totals.rate.source === "captured" ? "rate captured at approval" : "current rate — none captured on this dispatch"}).`
              : "Transport can't be expressed in the goods currency — no exchange rate."}
          </div>
        )}

        {d.notes && <div style={{ marginTop: 16, fontSize: 12 }}><b>Notes: </b>{d.notes}</div>}

        <div style={{ display: "flex", gap: 40, marginTop: 30, flexWrap: "wrap" }}>
          <div style={{ flex: 1 }}>
            <div style={{ borderBottom: `1px solid ${DOC_THEME.text}`, height: 40 }} />
            <div style={{ fontSize: 11.5, fontWeight: 650, marginTop: 6 }}>Driver Signature</div>
          </div>
          <div style={{ flex: 1 }}>
            <div style={{ borderBottom: `1px solid ${DOC_THEME.text}`, height: 40 }} />
            <div style={{ fontSize: 11.5, fontWeight: 650, marginTop: 6 }}>Received By (Central Stock)</div>
          </div>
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
