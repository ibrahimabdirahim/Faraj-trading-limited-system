import { prisma } from "@/lib/db";
import { checkPageAccess, hasPermission } from "@/lib/permissions";
import { getCustomersWithBalances } from "@/lib/customers";
import { fmtDateInput } from "@/lib/format";
import CustomerTabs from "@/components/customers/CustomerTabs";
import RecordSaleForm from "@/components/customers/RecordSaleForm";
import SalesTable, { type SaleRow } from "@/components/customers/SalesTable";
import AccessDenied from "@/components/shared/AccessDenied";
import PageHeader from "@/components/shared/PageHeader";
import { getConfiguredTimezone } from "@/lib/timezone";
import { getDispatchProductOptions } from "@/lib/distribution";

export const dynamic = "force-dynamic";

// Sales tab (§6/§7 of the Customers feature spec, dual-currency redesign 2026-09-13) — mirrors
// the Supplier Purchases page's own structure (record form + table), scoped to CustomerSale
// instead. Customers are fetched WITH their live canonical balances (getCustomersWithBalances) —
// RecordSaleForm's own "Customer Outstanding"/"Balance After Sale" preview needs the real
// balanceCdf/balanceUsd, never a UI-only figure.
export default async function CustomerSalesPage() {
  const { user, allowed } = await checkPageAccess("customers", "view");
  if (!allowed) return <AccessDenied module="Customer Sales" />;
  const [canCreate, canEdit, canDelete, canExport, canCreateProduct, tz] = await Promise.all([
    hasPermission(user.id, "customers", "create"),
    hasPermission(user.id, "customers", "edit"),
    hasPermission(user.id, "customers", "delete"),
    hasPermission(user.id, "customers", "export"),
    hasPermission(user.id, "products", "create"),
    getConfiguredTimezone(),
  ]);

  const [sales, customers, products] = await Promise.all([
    prisma.customerSale.findMany({ orderBy: [{ date: "desc" }, { id: "desc" }], include: { customer: true, createdBy: true, lines: true }, take: 300 }),
    // Fetched unfiltered — a sale already tied to a since-deactivated customer still needs that
    // customer to appear in its edit dropdown (same convention as PurchasesPage's own suppliers).
    getCustomersWithBalances(),
    // Every saved product (no stock/status filter) WITH its last purchase price / catalog cost —
    // the same canonical builder Branch Goods Dispatch uses, so New Sale can prefill Unit Price.
    getDispatchProductOptions(),
  ]);
  const activeCustomers = customers.filter((c) => c.status === "Active");

  const rows: SaleRow[] = sales.map((s) => ({
    id: s.id, version: s.version, seq: s.seq, customerId: s.customerId, customerName: s.customer.name, date: fmtDateInput(s.date),
    referenceNumber: s.referenceNumber, amountCdf: s.amountCdf, amountUsd: s.amountUsd, currency: s.currency, exchangeRate: s.exchangeRate, notes: s.notes,
    createdByName: s.createdBy?.name ?? "—",
    stockAccounted: s.stockAccounted,
    lines: s.lines.map((l) => ({ productId: l.productId, productName: l.productName, quantity: l.quantity, unit: l.unit, unitPrice: l.unitPrice, lineTotal: l.lineTotal })),
    voided: !!s.voidedAt, voidReason: s.voidReason,
  }));

  return (
    <>
      <PageHeader
        title="Sales"
        subtitle="Customer sales invoices & product detail"
        actions={canCreate && <RecordSaleForm customers={activeCustomers} products={products} canCreateProduct={canCreateProduct} tz={tz} />}
      />
      <CustomerTabs />
      <SalesTable rows={rows} customers={customers} canEdit={canEdit} canDelete={canDelete} canExport={canExport} products={products} canCreateProduct={canCreateProduct} tz={tz} />
    </>
  );
}
