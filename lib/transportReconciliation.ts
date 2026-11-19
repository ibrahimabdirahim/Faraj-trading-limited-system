// FOUR-WAY Transport Outstanding reconciliation (2026-11-19): the four places that show Transport Outstanding, each read through ITS OWN production path, normalised to ONE perspective and compared.
//   1. Suppliers → Transport → Generate Report   (getReportTable("transport") Total row; whole-company default window)
//   2. Transport → Driver Outstanding            (the Drivers List: getDrivers({withTransport}) → lib/driverOutstanding.ts)
//   3. Dashboard → Transport                     (getDashboardOverview().transport)
//   4. Reports → Faraj General Report → Transport (getManagementSummary().transport + getGeneralReportUsd)
// Perspective of the table: DRIVERS' (positive = Faraj owes the driver(s), negative = drivers overpaid / Faraj credit). The Dashboard and General Report carry the COMPANY perspective (owed = negative) and are flipped here.
// Read-only. Nothing here is a calculation of its own — it only reads the four paths and compares them.
import { getReportTable } from "./reports";
import { getDrivers, getTransportPayablePosition } from "./drivers";
import { aggregateDriverOutstanding, outstandingLabel } from "./driverOutstanding";
import { getDashboardOverview } from "./dashboardOverview";
import { getManagementSummary, getGeneralReportUsd } from "./managementSummary";

export type FourWayRow = { location: string; cdf: number; usd: number; usdValue: number | null; label: string; matchesDriverOutstanding: boolean };
const num = (v: unknown) => (typeof v === "number" ? v : Number(String(v).replace(/[^0-9.\-]/g, "")) || 0);
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol;

// "$1,557.13" → 1557.13 ; "($1,557.13)" → −1557.13 (the report's USD-equivalent note uses fmtUsdCell)
export function parseUsdCell(text: string): number | null { const m = /\(?\$([0-9][0-9,]*(?:\.[0-9]+)?)\)?/.exec(text); if (!m) return null; const v = Number(m[1].replace(/,/g, "")); return /^\(/.test(m[0]) ? -v : v; }

export async function getTransportOutstandingFourWay(): Promise<{ rows: FourWayRow[]; allMatch: boolean }> {
  const [report, drivers, overview, summary, position] = await Promise.all([getReportTable("transport", {}), getDrivers({ withTransport: true }), getDashboardOverview(), getManagementSummary(), getTransportPayablePosition()]);
  const general = await getGeneralReportUsd(summary);
  const t = report.totals ?? []; const cols = report.columns;
  const iUsd = cols.indexOf("Outstanding USD"), iCdf = cols.indexOf("Outstanding CDF");
  const reportNote = [report.subtitle, ...(report.notes ?? [])].join(" ");
  const reportUsdValue = (() => { const i = reportNote.indexOf("USD equivalent as on the Faraj General Report:"); return i < 0 ? null : parseUsdCell(reportNote.slice(i + 46)); })();
  const d = aggregateDriverOutstanding(drivers.flatMap((x) => x.transport));
  // The USD value in the drivers' perspective = −(company-perspective figure).
  const rows: FourWayRow[] = [
    { location: "Supplier Transport Report", cdf: num(t[iCdf]), usd: num(t[iUsd]), usdValue: reportUsdValue == null ? null : -reportUsdValue + 0, label: outstandingLabel(num(t[iCdf])), matchesDriverOutstanding: false },
    { location: "Driver Outstanding", cdf: d.CDF.net, usd: d.USD.net, usdValue: -position.usd + 0, label: outstandingLabel(d.CDF.net), matchesDriverOutstanding: true },
    { location: "Dashboard Transport", cdf: -overview.transport.cdf + 0, usd: -overview.transport.usd + 0, usdValue: -overview.transport.usdEquivalent + 0, label: outstandingLabel(-overview.transport.cdf), matchesDriverOutstanding: false },
    { location: "Faraj General Report", cdf: -summary.transport.cdf + 0, usd: -summary.transport.usd + 0, usdValue: -general.transport + 0, label: outstandingLabel(-summary.transport.cdf), matchesDriverOutstanding: false },
  ];
  const ref = rows[1];
  for (const r of rows) r.matchesDriverOutstanding = near(r.cdf, ref.cdf, 0.5) && near(r.usd, ref.usd, 0.005) && (r.usdValue == null || ref.usdValue == null || near(r.usdValue, ref.usdValue, 0.005));
  return { rows, allMatch: rows.every((r) => r.matchesDriverOutstanding) };
}
