import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getSuppliersWithBalances } from "@/lib/metrics";
import { getDeclarersWithBalances } from "@/lib/declarers";
import { fmtDateInput, fmt } from "@/lib/format";
import { getBranchAccess, branchWhere, branchIdWhere } from "@/lib/branchAccess";
import SupplierTabs from "@/components/suppliers/SupplierTabs";
import PaySupplierForm from "@/components/suppliers/PaySupplierForm";
import PaymentsTable, { type PaymentRow } from "@/components/suppliers/PaymentsTable";
import PayDeclarerForm from "@/components/suppliers/PayDeclarerForm";
import DeclarerPaymentsTable, { type DeclarerPaymentRow } from "@/components/suppliers/DeclarerPaymentsTable";
import PaymentsTypeSwitch from "@/components/suppliers/PaymentsTypeSwitch";
import AccessDenied from "@/components/shared/AccessDenied";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

export default async function PaymentsPage() {
  const { user, allowed } = await checkPageAccess("suppliers", "view");
  if (!allowed) return <AccessDenied module="Supplier Payments" />;
  // access is independent of the permission checks — batched into the same round-trip instead
  // of a trailing sequential single-await.
  const [canCreate, canEdit, canDelete, canApprove, canExport, tz, access] = await Promise.all([
    hasPermission(user.id, "suppliers", "create"),
    hasPermission(user.id, "suppliers", "edit"),
    hasPermission(user.id, "suppliers", "delete"),
    hasPermission(user.id, "suppliers", "approve"),
    hasPermission(user.id, "suppliers", "export"),
    getConfiguredTimezone(),
    getBranchAccess(user.id, user.roleRef?.key),
  ]);
  // A null branchId payment is "company-wide" — {in: branchIds} on a nullable column already
  // excludes those for a branch-restricted viewer, same rule as CompanyExpense.
  const [payments, suppliers, declarerPayments, declarers, branches] = await Promise.all([
    prisma.supplierPayment.findMany({ where: branchWhere(access), orderBy: [{ date: "desc" }, { id: "desc" }], include: { supplier: true, createdBy: true, branch: true }, take: 300 }),
    getSuppliersWithBalances(),
    // Declarer Payments are company-wide (see getDeclarerPaymentsPage's own comment) — not
    // branch-scoped, matching how Declarer balances/stock are already read everywhere else.
    // `purchase` carries the Supplier + Products a payment is settling (§3/§25) — never re-entered.
    prisma.declarerPayment.findMany({
      orderBy: [{ date: "desc" }, { id: "desc" }],
      include: { declarer: true, createdBy: true, branch: true, purchase: { include: { supplier: { select: { name: true } }, lines: { select: { productName: true, quantity: true } } } } },
      take: 300,
    }),
    getDeclarersWithBalances(),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
  ]);

  const rows: PaymentRow[] = payments.map((p) => ({
    id: p.id, version: p.version, seq: p.seq, supplierId: p.supplierId, supplierName: p.supplier.name, date: fmtDateInput(p.date),
    amountUsd: p.amountUsd, amountCdf: p.amountCdf, usdSettlesCdf: p.usdSettlesCdf, cdfSettlesUsd: p.cdfSettlesUsd, exchangeRate: p.exchangeRate,
    method: p.method, referenceNumber: p.referenceNumber, notes: p.notes, createdByName: p.createdBy?.name ?? "—",
    status: p.status, locked: p.locked, branchId: p.branchId, branchName: p.branch?.name ?? null, kind: p.kind,
  }));
  const activeSuppliers = suppliers.filter((s) => s.status === "Active");

  const declarerRows: DeclarerPaymentRow[] = declarerPayments.map((p) => ({
    id: p.id, version: p.version, seq: p.seq, declarerId: p.declarerId, declarerName: p.declarer.name, date: fmtDateInput(p.date),
    amountUsd: p.amountUsd, amountCdf: p.amountCdf, usdSettlesCdf: p.usdSettlesCdf, cdfSettlesUsd: p.cdfSettlesUsd, exchangeRate: p.exchangeRate,
    method: p.method, referenceNumber: p.referenceNumber, notes: p.notes, createdByName: p.createdBy?.name ?? "—",
    status: p.status, locked: p.locked, branchId: p.branchId, branchName: p.branch?.name ?? null,
    purchaseId: p.purchaseId, supplierName: p.purchase?.supplier.name ?? null,
    products: p.purchase ? p.purchase.lines.map((l) => `${l.productName} (${fmt(l.quantity)})`).join(", ") || "—" : null,
  }));
  const activeDeclarers = declarers.filter((d) => d.status === "Active");

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Payments</div><div className="page-sub">Payment history &amp; remaining balance</div></div>
      </div>
      <SupplierTabs />
      {/* Unfiltered supplier/declarer lists (not the active-only ones) passed to each table below
          — a payment already tied to a since-deactivated supplier/declarer still needs it in its
          own edit dropdown, same convention as GoodsReceivedTable. */}
      <PaymentsTypeSwitch
        supplierAction={canCreate ? <><PaySupplierForm suppliers={activeSuppliers} branches={branches} tz={tz} /><PaySupplierForm suppliers={activeSuppliers} branches={branches} tz={tz} mode="receive-cash" /></> : null}
        declarerAction={canCreate ? <PayDeclarerForm declarers={activeDeclarers} branches={branches} tz={tz} /> : null}
        supplierPanel={<PaymentsTable rows={rows} suppliers={suppliers} branches={branches} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} canExport={canExport} tz={tz} />}
        declarerPanel={<DeclarerPaymentsTable rows={declarerRows} declarers={declarers} branches={branches} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} canExport={canExport} tz={tz} />}
      />
    </>
  );
}
