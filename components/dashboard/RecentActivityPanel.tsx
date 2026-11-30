"use client";
import { makeSortableHeader } from "@/components/shared/SortableHeader";
import { useSortableRows } from "@/lib/useSortableRows";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import { formatLocalDateTime } from "@/lib/timezone";
import type { RecentActivityRow } from "@/lib/dashboardOverview";

const ACTION_LABEL: Record<string, string> = {
  create: "Created", update: "Updated", delete: "Deleted", void: "Voided",
  approve: "Approved", unapprove: "Unapproved", submit: "Submitted", reject: "Rejected", cancel: "Cancelled",
};

const ENTITY_LABEL: Record<string, string> = {
  BranchPayment: "Cash Collection", SupplierPayment: "Supplier Payment", CustomerPayment: "Customer Payment",
  DeclarerPayment: "Declarer Payment", SupplierPurchase: "Purchase", CustomerSale: "Customer Sale",
  DeclarerDispatch: "Declarer Dispatch", BranchGoodsDispatch: "Branch Goods Dispatch",
  DailyReport: "Daily Report", CompanyExpense: "Expense",
  BranchCashGiven: "Give Cash", SupplierReceiveCash: "Receive Cash",
};

// Recent Activity (§11) — reads AuditLog rows every one of the 9 real business mutations already
// writes (audit()/auditChange() in app/actions.ts) via getRecentActivityFeed (lib/
// dashboardOverview.ts) — a narrower query over existing data, never new event tracking. Gated by
// the caller on the same "audit-log:view" permission the full Audit Log page itself requires (see
// app/(app)/page.tsx), so this panel never shows actor-level activity to a user who couldn't
// already open /audit-log directly.
//
// Columns: Time / Type / Description / Entity / User. AuditLog has no separate structured
// "amount" field (schema intentionally untouched by this ticket) — every money-related detail
// string already embeds the formatted amount (see app/actions.ts's own audit()/auditChange()
// call sites, e.g. describePaymentAmounts(...)/money(...)), so Description already carries it
// rather than duplicating it into a parsed-out column.
// Sort keys read each row's UNDERLYING value (never the formatted cell). Module-level so the
// reference is stable across renders, as useSortableRows requires.
const SORTERS = {
  time: (r: RecentActivityRow) => new Date(r.createdAt).getTime(), type: (r: RecentActivityRow) => r.action,
  description: (r: RecentActivityRow) => r.detail, entity: (r: RecentActivityRow) => r.entity, user: (r: RecentActivityRow) => r.actorName,
};

export default function RecentActivityPanel({ rows, tz }: { rows: RecentActivityRow[]; tz: string }) {
  // Display order only (see lib/useSortableRows.ts) — no initial sort, so the page opens in its existing order.
  const { sorted, sortKey, sortDir, toggleSort } = useSortableRows(rows, SORTERS);
  const h = makeSortableHeader(sortKey, sortDir, (k) => toggleSort(k as never));
  return (
    <div className="report-chart-card compact">
      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
        <div className="report-section-title" style={{ margin: 0 }}><Icon name="history" size={13} />Recent Activity</div>
        <Link href="/audit-log" className="mini-btn" style={{ marginLeft: "auto" }}>View Activity →</Link>
      </div>
      {rows.length === 0 ? (
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--muted)", fontSize: 11.5, padding: "10px 0" }}>
          No recent activity.
        </div>
      ) : (
        <>
          <div className="table-wrap">
            {/* Fixed narrow anchors for Time/Type/Entity/User, Description gets whatever's left —
                this card is the smaller ~4/12 column next to Top Performing Branches (2026-09-16
                "Final Dashboard Layout Rebuild"), so every other column is trimmed to its shortest
                readable width and Description truncates with an ellipsis (title attr on the cell
                carries the full text) rather than forcing the table wider than the card. Hidden on
                mobile (.recent-activity-table, app/globals.css) in favor of the card list below —
                same rows, same fields, never a squeezed desktop table (§15). */}
            <table className="dash-table recent-activity-table" style={{ tableLayout: "fixed", width: "100%" }}>
              <colgroup>
                <col style={{ width: 104 }} /><col style={{ width: 62 }} /><col /><col style={{ width: 72 }} /><col style={{ width: 52 }} />
              </colgroup>
              <thead>
                <tr>
                  {h("Time", "time")}{h("Type", "type")}{h("Description", "description")}{h("Entity", "entity")}{h("User", "user")}
                </tr>
              </thead>
              <tbody>
                {sorted.map((r) => (
                  <tr key={r.id}>
                    <td style={{ color: "var(--muted)", whiteSpace: "nowrap" }}>{formatLocalDateTime(r.createdAt, tz)}</td>
                    <td style={{ whiteSpace: "nowrap" }}>{ACTION_LABEL[r.action] ?? r.action}</td>
                    <td style={{ color: "var(--text-2)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }} title={r.detail}>{r.detail}</td>
                    <td style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{ENTITY_LABEL[r.entity] ?? r.entity}</td>
                    <td style={{ color: "var(--muted)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.actorName}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* Mobile card list (§10, .recent-activity-mobile-list hidden ≥769px) — the exact same
              rows/fields as the table above (Entity/Action/Description/branchName/Time/actorName),
              never a re-derived or parsed-out figure: AuditLog's own `detail` string already
              carries whatever amount is relevant to that event (see this file's own top comment
              on why there's no separate structured "amount" column to pull one out of). */}
          <div className="recent-activity-mobile-list">
            {rows.map((r) => (
              <div key={r.id} className="ra-card">
                <div className="ra-card-top">
                  <span className="ra-card-type">{ACTION_LABEL[r.action] ?? r.action} {ENTITY_LABEL[r.entity] ?? r.entity}</span>
                  <span className="ra-card-time">{formatLocalDateTime(r.createdAt, tz)}</span>
                </div>
                <div className="ra-card-detail">{r.detail}</div>
                <div className="ra-card-meta">{r.branchName ? `${r.branchName} · ` : ""}{r.actorName}</div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
