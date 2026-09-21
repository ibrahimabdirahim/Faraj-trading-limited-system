import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getCustomersWithBalances } from "@/lib/customers";
import { fmtDateInput, fmt } from "@/lib/format";
import { getBranchAccess, branchIdWhere } from "@/lib/branchAccess";
import CustomerTabs from "@/components/customers/CustomerTabs";
import ReceiveCustomerPaymentForm from "@/components/customers/ReceiveCustomerPaymentForm";
import CustomerPaymentsTable, { type CustomerPaymentRow } from "@/components/customers/CustomerPaymentsTable";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// Payments tab (§9-12 of the Customers feature spec) — mirrors the Supplier/Declarer Payments
// page structure, scoped to CustomerPayment instead. `sale` carries the Related Sale's
// reference/products a payment is settling (§12) — never re-entered.
export default async function CustomerPaymentsPage() {
  const { user, allowed } = await checkPageAccess("customers", "view");
  if (!allowed) return <AccessDenied module="Customer Payments" />;
  // access is independent of the permission checks — batched into the same round-trip instead
  // of a trailing sequential single-await.
  const [canCreate, canEdit, canDelete, canApprove, canExport, tz, access] = await Promise.all([
    hasPermission(user.id, "customers", "create"),
    hasPermission(user.id, "customers", "edit"),
    hasPermission(user.id, "customers", "delete"),
    hasPermission(user.id, "customers", "approve"),
    hasPermission(user.id, "customers", "export"),
    getConfiguredTimezone(),
    getBranchAccess(user.id, user.roleRef?.key),
  ]);
  const [payments, customers, branches] = await Promise.all([
    prisma.customerPayment.findMany({
      orderBy: [{ date: "desc" }, { id: "desc" }],
      include: { customer: true, createdBy: true, branch: true, sale: { select: { referenceNumber: true, lines: { select: { productName: true, quantity: true } } } } },
      take: 300,
    }),
    getCustomersWithBalances(),
    prisma.branch.findMany({ where: { type: "branch", active: true, ...branchIdWhere(access) }, orderBy: { sortOrder: "asc" }, select: { id: true, name: true } }),
  ]);

  const rows: CustomerPaymentRow[] = payments.map((p) => ({
    id: p.id, version: p.version, seq: p.seq, customerId: p.customerId, customerName: p.customer.name, date: fmtDateInput(p.date),
    amountUsd: p.amountUsd, amountCdf: p.amountCdf, usdSettlesCdf: p.usdSettlesCdf, cdfSettlesUsd: p.cdfSettlesUsd, exchangeRate: p.exchangeRate,
    method: p.method, referenceNumber: p.referenceNumber, notes: p.notes, createdByName: p.createdBy?.name ?? "—",
    status: p.status, locked: p.locked, branchId: p.branchId, branchName: p.branch?.name ?? null,
    saleId: p.saleId, saleReference: p.sale?.referenceNumber ?? null,
    products: p.sale ? p.sale.lines.map((l) => `${l.productName} (${fmt(l.quantity)})`).join(", ") || "—" : null,
  }));
  const activeCustomers = customers.filter((c) => c.status === "Active");

  return (
    <>
      <PageHeader
        title="Payments"
        subtitle="Customer payment history & remaining balance"
        actions={canCreate && <ReceiveCustomerPaymentForm customers={activeCustomers} branches={branches} tz={tz} />}
      />
      <CustomerTabs />
      <CustomerPaymentsTable rows={rows} customers={customers} branches={branches} canApprove={canApprove} canEdit={canEdit} canDelete={canDelete} canExport={canExport} tz={tz} />
    </>
  );
}
