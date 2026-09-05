import Link from "next/link";
import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getDeclarationDetail } from "@/lib/declarations";
import { fmtDate, fmtTime, fmtQty, money, fmt, fmtDateInput } from "@/lib/format";
import { convertOneWay } from "@/lib/currencySettlementMath";
import Icon from "@/components/shared/Icon";
import AccessDenied from "@/components/shared/AccessDenied";
import StatusBadge from "@/components/shared/StatusBadge";
import EmptyState from "@/components/shared/EmptyState";
import DeclarationForm from "@/components/suppliers/DeclarationForm";
import PayDeclarationForm from "@/components/suppliers/PayDeclarationForm";
import DeclarationPaymentsTable from "@/components/suppliers/DeclarationPaymentsTable";

export const dynamic = "force-dynamic";

const GR_STATUS_TONE = { approved: "approved", pending: "pending" } as const;

export default async function DeclarationDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { user, allowed } = await checkPageAccess("suppliers", "view");
  if (!allowed) return <AccessDenied module="Declarations" />;
  const [canEdit, canApprove, canDelete] = await Promise.all([
    hasPermission(user.id, "suppliers", "edit"),
    hasPermission(user.id, "suppliers", "approve"),
    hasPermission(user.id, "suppliers", "delete"),
  ]);

  const { id } = await params;
  const [d, allSuppliers] = await Promise.all([
    getDeclarationDetail(id),
    prisma.supplier.findMany({ orderBy: { name: "asc" }, select: { id: true, name: true } }),
  ]);
  if (!d) return <div style={{ padding: 40 }}><AccessDenied module="this declaration" reason="This declaration no longer exists." hint={false} /></div>;

  // A lightweight activity feed reusing the existing company-wide AuditLog — every create/update/
  // approve/unapprove/delete action for this declaration and its own payments already writes a
  // detail string starting with the declaration number (see app/actions.ts), so no separate
  // per-record activity table is needed.
  const activity = await prisma.auditLog.findMany({
    where: { entity: { in: ["Declaration", "DeclarationPayment"] }, detail: { startsWith: d.declarationNumber } },
    orderBy: { createdAt: "desc" },
    include: { user: true },
    take: 100,
  });

  const cur = d.currency as "CDF" | "USD";
  const declarationContext = { id: d.id, declarationNumber: d.declarationNumber, currency: d.currency, outstanding: d.outstanding };
  // Purely informational — the snapshotted rate this declaration was entered with (never today's
  // current rate), and the equivalent-currency figure derived live from it. Never affects
  // d.totalAmount/currency or Declaration/Supplier Outstanding.
  const otherCurrency: "CDF" | "USD" = cur === "USD" ? "CDF" : "USD";
  const converted = d.exchangeRate ? convertOneWay(d.totalAmount, cur, d.exchangeRate) : null;

  return (
    <>
      <div className="page-head">
        <div>
          <div className="page-title" style={{ fontFamily: "var(--mono)" }}>{d.declarationNumber}</div>
          <div className="page-sub">{d.supplierName} · {fmtDate(d.date)}</div>
        </div>
        <div className="head-actions">
          <Link href="/suppliers/declarations" className="btn"><Icon name="history" className="ico" size={15} />Back</Link>
          {canEdit && (
            <DeclarationForm
              suppliers={allSuppliers}
              declaration={{ id: d.id, version: d.version, declarationNumber: d.declarationNumber, supplierId: d.supplierId, date: fmtDateInput(d.date), reference: d.reference, currency: d.currency, totalAmount: d.totalAmount, exchangeRate: d.exchangeRate, notes: d.notes, status: d.status }}
              trigger={<button className="btn"><Icon name="edit" className="ico" size={15} />Edit</button>}
            />
          )}
        </div>
      </div>

      <div className="card" style={{ padding: 18, marginBottom: 16 }}>
        <div style={{ display: "flex", gap: 10, alignItems: "center", marginBottom: 14 }}>
          <StatusBadge status={d.status} tone={d.status === "open" ? "approved" : "missing"} label={d.status === "open" ? "Open" : "Closed"} />
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(4,1fr)", gap: "10px 18px" }}>
          <div><div className="field-label">Supplier</div><div style={{ fontWeight: 650 }}>{d.supplierName}</div></div>
          <div><div className="field-label">Currency</div><div style={{ fontWeight: 650 }}>{d.currency}</div></div>
          <div><div className="field-label">Total Declaration Amount</div><div style={{ fontWeight: 650 }}>{money(d.totalAmount, cur)}</div></div>
          <div><div className="field-label">Paid</div><div style={{ fontWeight: 650 }}>{money(d.paid, cur)}</div></div>
          <div><div className="field-label">Outstanding</div><div style={{ fontWeight: 700, color: d.outstanding > 0 ? "var(--crit)" : "var(--good)" }}>{money(d.outstanding, cur)}</div></div>
          <div><div className="field-label">Recorded By</div><div style={{ fontWeight: 650 }}>{d.createdByName}</div></div>
          {d.exchangeRate && (
            <div><div className="field-label">Exchange Rate</div><div style={{ fontWeight: 650 }}>1 USD = {fmt(d.exchangeRate)} CDF</div></div>
          )}
          {converted !== null && (
            <div><div className="field-label">Converted ({otherCurrency})</div><div style={{ fontWeight: 650 }}>{money(converted, otherCurrency)}</div></div>
          )}
        </div>
        {d.reference && <div style={{ marginTop: 14 }}><div className="field-label">Description / Reference</div><div style={{ fontSize: 13.5 }}>{d.reference}</div></div>}
        {d.notes && <div style={{ marginTop: 14 }}><div className="field-label">Notes</div><div style={{ fontSize: 13.5 }}>{d.notes}</div></div>}
        {d.products.length > 0 && (
          <div style={{ marginTop: 14 }}>
            <div className="field-label">Products</div>
            <div style={{ fontSize: 13.5 }}>{d.products.map((p) => `${p.productName} — ${fmtQty(p.quantity)}`).join(", ")}</div>
          </div>
        )}
      </div>

      <div className="card" style={{ padding: 18, marginBottom: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <div style={{ fontWeight: 700 }}>Linked Goods Received</div>
        </div>
        {d.goodsReceipts.length === 0 ? (
          <EmptyState icon="inventory" title="No goods received linked yet" description="Goods Received can link to this declaration from the Goods Received form's own Declaration picker." />
        ) : (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Date</th><th>Branch</th><th>Goods</th><th>Status</th></tr></thead>
              <tbody>
                {d.goodsReceipts.map((g) => (
                  <tr key={g.id}>
                    <td className="num">{fmtDate(g.date)}</td>
                    <td className="t-sub">{g.branchName}</td>
                    <td className="t-sub">{g.lines.map((l) => `${l.productName} ×${fmtQty(l.quantity)}`).join(", ")}</td>
                    <td><StatusBadge status={g.status} tone={GR_STATUS_TONE[g.status as keyof typeof GR_STATUS_TONE] ?? "missing"} label={g.status === "approved" ? "Approved" : "Pending"} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card" style={{ padding: 18, marginBottom: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <div style={{ fontWeight: 700 }}>Declaration Payments</div>
          {canEdit && <PayDeclarationForm declaration={declarationContext} />}
        </div>
        <DeclarationPaymentsTable rows={d.payments} declaration={declarationContext} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} />
      </div>

      <div className="card" style={{ padding: 18 }}>
        <div style={{ fontWeight: 700, marginBottom: 12 }}>Activity</div>
        {activity.length === 0 ? (
          <div style={{ fontSize: 13, color: "var(--muted)" }}>No activity recorded yet.</div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {activity.map((a) => (
              <div key={a.id} style={{ fontSize: 12.5, borderBottom: "1px solid var(--border)", paddingBottom: 8 }}>
                <div><b>{a.user?.name ?? "System"}</b> {a.action} · {fmtDate(a.createdAt)} {fmtTime(a.createdAt)}</div>
                <div style={{ color: "var(--muted)" }}>{a.detail}</div>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
