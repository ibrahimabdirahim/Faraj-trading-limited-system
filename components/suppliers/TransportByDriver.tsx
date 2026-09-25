"use client";
import Link from "next/link";
import { money } from "@/lib/format";
import type { DriverTransportTotals } from "@/lib/transport";

// "Transport by Driver" (2026-09-25, Part 19) — a compact per-driver, per-currency overview inside
// the Transport Obligations tab. Rows come from foldTransportByDriver over the SAME filtered rows
// the table shows, so this can never disagree with it; a driver's name links to THE Driver
// Profile. Currencies are separate rows, never blended. Purchase-sourced or driverless transport
// has no driver to attribute to and is simply absent here (still counted in the page totals).
export default function TransportByDriver({ rows }: { rows: DriverTransportTotals[] }) {
  if (rows.length === 0) return null;
  const showCurrency = new Set(rows.map((r) => r.currency)).size > 1;
  return (
    <div style={{ margin: "0 0 14px" }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: "var(--muted)", letterSpacing: ".04em", marginBottom: 6 }}>TRANSPORT BY DRIVER</div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Driver</th><th>Driver No.</th>{showCurrency && <th>Currency</th>}<th className="num">Jobs</th><th className="num">Transport</th><th className="num">Paid</th><th className="num">Outstanding</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.driverId}:${r.currency}`}>
                <td className="t-name"><Link href={`/inventory/drivers/${r.driverId}`}>{r.driverName}</Link></td>
                <td className="t-sub" style={{ fontFamily: "var(--mono)" }}>{r.driverNo || "—"}</td>
                {showCurrency && <td className="t-sub">{r.currency}</td>}
                <td className="num">{r.jobs}</td>
                <td className="num">{money(r.transportCost, r.currency)}</td>
                <td className="num">{money(r.paid, r.currency)}</td>
                <td className="num" style={{ color: r.outstanding > 0 ? "var(--crit)" : undefined, fontWeight: r.outstanding > 0 ? 650 : undefined }}>{money(r.outstanding, r.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
