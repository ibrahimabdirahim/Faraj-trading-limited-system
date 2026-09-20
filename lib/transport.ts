// Transport is a SEPARATE financial obligation from its source Supplier Purchase or Declarer
// Dispatch (2026-09-20 "Correct Transport Workflow" — replaces the earlier
// transportCost/transportCurrency fields that folded transport into those records directly). This
// file is the read-side counterpart to the Transport/TransportPayment models (schema.prisma) and
// the createTransport/createTransportPayment actions (app/actions.ts): it powers the "Transport
// Payable" list screen, the same way lib/metrics.ts's supplierPaymentStatus/getSuppliersWithBalances
// power the Supplier one. Outstanding/paid/status are always COMPUTED live here from Transport.amount
// minus the sum of its TransportPayments — never stored — mirroring this app's "compute, don't
// store" convention used everywhere else (Available Cash, Outstanding Supplier Balance, etc.).
import { prisma } from "./db";
import { fmtDateInput } from "./format";

export type TransportPaymentStatus = "paid" | "partial" | "unpaid";

// Transport is single-currency (amount+currency, never dual amountCdf/amountUsd — see Transport's
// own schema comment), so its status is a plain amount-vs-paid comparison, not
// supplierPaymentStatus()'s two-currency-balance logic.
export function transportPaymentStatus(amount: number, paid: number): TransportPaymentStatus {
  if (paid <= 0) return "unpaid";
  if (paid >= amount) return "paid";
  return "partial";
}

export type TransportPaymentRow = {
  id: string; amount: number; currency: string; date: string; method: string; referenceNumber: string; notes: string; createdByName: string;
};

export function transportNumber(seq: number): string {
  return `TR-${1000 + seq}`;
}

export type TransportPayableRow = {
  id: string; seq: number; transporterName: string; amount: number; currency: string; date: string; reference: string; notes: string;
  paid: number; outstanding: number; status: TransportPaymentStatus;
  sourceType: "purchase" | "dispatch"; sourceId: string; sourceLabel: string;
  // Who the source belongs to — lets the Transport report filter by supplier/declarer.
  sourceSupplierId: string | null; sourceDeclarerId: string | null;
  createdByName: string;
  payments: TransportPaymentRow[];
};

// One list, sourced from BOTH Supplier Purchase and Declarer Dispatch Transport records — the
// Transport Payable screen shows every transport obligation company-wide regardless of which side
// created it, exactly like the Payments screen already lists Supplier and Declarer payments
// side-by-side despite coming from different source transactions.
// `range` narrows by the Transport's OWN date (the obligation); its payments are always ALL the
// payments recorded against it, whenever they were made — paid/outstanding are a current-state
// fact about that obligation, never a partial-period figure.
export async function getTransportPayableRows(range?: { from: Date; to: Date }): Promise<TransportPayableRow[]> {
  const rows = await prisma.transport.findMany({
    where: range ? { date: { gte: range.from, lt: range.to } } : undefined,
    orderBy: { date: "desc" },
    include: {
      payments: { orderBy: { date: "desc" }, include: { createdBy: { select: { name: true } } } },
      purchase: { select: { id: true, invoiceNumber: true, supplierId: true, supplier: { select: { name: true } } } },
      dispatch: { select: { id: true, reference: true, declarerId: true, declarer: { select: { name: true } } } },
      createdBy: { select: { name: true } },
    },
  });
  return rows.map((t) => {
    const paid = t.payments.reduce((a, p) => a + p.amount, 0);
    const outstanding = t.amount - paid;
    const sourceType: "purchase" | "dispatch" = t.purchaseId ? "purchase" : "dispatch";
    const sourceId = t.purchaseId ?? t.dispatchId ?? "";
    const sourceLabel = t.purchase
      ? `${t.purchase.supplier.name}${t.purchase.invoiceNumber ? ` · ${t.purchase.invoiceNumber}` : ""}`
      : t.dispatch
        ? `${t.dispatch.declarer.name}${t.dispatch.reference ? ` · ${t.dispatch.reference}` : ""}`
        : "—";
    return {
      id: t.id, seq: t.seq, transporterName: t.transporterName || "—", amount: t.amount, currency: t.currency,
      date: fmtDateInput(t.date), reference: t.reference, notes: t.notes,
      paid, outstanding, status: transportPaymentStatus(t.amount, paid),
      sourceType, sourceId, sourceLabel, sourceSupplierId: t.purchase?.supplierId ?? null, sourceDeclarerId: t.dispatch?.declarerId ?? null,
      createdByName: t.createdBy?.name ?? "—",
      payments: t.payments.map((p) => ({
        id: p.id, amount: p.amount, currency: p.currency, date: fmtDateInput(p.date),
        method: p.method, referenceNumber: p.referenceNumber, notes: p.notes, createdByName: p.createdBy?.name ?? "—",
      })),
    };
  });
}
