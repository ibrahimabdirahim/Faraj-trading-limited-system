import { checkPageAccess } from "@/lib/permissions";
import { getTransportPayableRows } from "@/lib/transport";
import SupplierTabs from "@/components/suppliers/SupplierTabs";
import TransportPayableTable from "@/components/suppliers/TransportPayableTable";
import AccessDenied from "@/components/shared/AccessDenied";
import { getConfiguredTimezone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// The "Transport Payable" screen (2026-09-20 "Correct Transport Workflow") — the ONE place that
// lists every Transport obligation (from both Supplier Purchases and Declarer Dispatches)
// company-wide, its transporter, cost, paid, and outstanding, with a button to record a payment.
// Gated under "suppliers" — see createTransport/createTransportPayment's own comment on why
// Transport/TransportPayment actions live there regardless of source.
export default async function TransportPage() {
  const { allowed } = await checkPageAccess("suppliers", "view");
  if (!allowed) return <AccessDenied module="Transport" />;
  const [rows, tz] = await Promise.all([getTransportPayableRows(), getConfiguredTimezone()]);

  return (
    <>
      <div className="page-head">
        <div><div className="page-title">Transport</div><div className="page-sub">Transport obligations &amp; outstanding balance</div></div>
      </div>
      <SupplierTabs />
      <TransportPayableTable rows={rows} tz={tz} />
    </>
  );
}
