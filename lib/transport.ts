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

// Transport Opening Balance (2026-09-22) — see TransportOpeningBalance's own schema comment. One
// row per currency; a currency with no row at all has no opening balance (0), same convention as
// every other opening-balance reader in this app (no row = nothing owed yet).
export type TransportOpeningBalanceRow = { id: string; currency: "CDF" | "USD"; amount: number; effectiveDate: string; notes: string };

export async function getTransportOpeningBalances(): Promise<TransportOpeningBalanceRow[]> {
  const rows = await prisma.transportOpeningBalance.findMany({ orderBy: { currency: "asc" } });
  return rows.map((r) => ({ id: r.id, currency: r.currency as "CDF" | "USD", amount: r.amount, effectiveDate: fmtDateInput(r.effectiveDate), notes: r.notes }));
}

// The sources a Transport can be recorded against from the Transport page's own "+ Record
// Transport" button (2026-09-22 Transport page redesign) — every non-voided Supplier Purchase and
// every Declarer Dispatch, newest first. The page-level form reuses the exact same createTransport
// action the per-row truck icon on the Purchases / Declarer Dispatch tables uses (a Transport must
// always belong to exactly one source — see Transport's own schema comment), so this is only a
// second ENTRY POINT, never a second creation path or a source-less obligation.
export type TransportSourceOption = { kind: "purchase" | "dispatch"; id: string; label: string; date: string; currency: "CDF" | "USD" };

export async function getTransportSourceOptions(): Promise<TransportSourceOption[]> {
  const [purchases, dispatches] = await Promise.all([
    prisma.supplierPurchase.findMany({
      where: { voidedAt: null }, orderBy: [{ date: "desc" }, { id: "desc" }], take: 300,
      select: { id: true, date: true, invoiceNumber: true, currency: true, supplier: { select: { name: true } } },
    }),
    prisma.declarerDispatch.findMany({
      orderBy: [{ date: "desc" }, { id: "desc" }], take: 300,
      select: { id: true, date: true, reference: true, declarer: { select: { name: true } } },
    }),
  ]);
  return [
    ...purchases.map((p) => ({ kind: "purchase" as const, id: p.id, label: `${p.supplier.name}${p.invoiceNumber ? ` · ${p.invoiceNumber}` : ""}`, date: fmtDateInput(p.date), currency: (p.currency === "USD" ? "USD" : "CDF") as "CDF" | "USD" })),
    ...dispatches.map((d) => ({ kind: "dispatch" as const, id: d.id, label: `${d.declarer.name}${d.reference ? ` · ${d.reference}` : ""}`, date: fmtDateInput(d.date), currency: "CDF" as const })),
  ];
}

// "purchase" (no linked GoodsReceipt) vs "goods_received" (the SAME SupplierPurchase.goodsReceiptId
// link Purchases/Goods Received already share elsewhere in this app) vs "dispatch" — a display-only
// refinement of the underlying purchaseId/dispatchId link (Transport still belongs to exactly one
// SOURCE ROW; this never adds a third relation column). Lets the Source column say plainly where an
// obligation came from (2026-09-22 redesign, §15/§16 "preserve its source").
export type TransportSourceType = "purchase" | "goods_received" | "dispatch";

export type TransportPayableRow = {
  id: string; seq: number; transporterName: string; amount: number; currency: string; date: string; reference: string; notes: string;
  paid: number; outstanding: number; status: TransportPaymentStatus;
  sourceType: TransportSourceType; sourceId: string; sourceLabel: string;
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
      purchase: { select: { id: true, invoiceNumber: true, supplierId: true, goodsReceiptId: true, supplier: { select: { name: true } } } },
      dispatch: { select: { id: true, reference: true, declarerId: true, declarer: { select: { name: true } } } },
      createdBy: { select: { name: true } },
    },
  });
  return rows.map((t) => {
    const paid = t.payments.reduce((a, p) => a + p.amount, 0);
    const outstanding = t.amount - paid;
    const sourceType: TransportSourceType = t.purchase ? (t.purchase.goodsReceiptId ? "goods_received" : "purchase") : "dispatch";
    const sourceId = t.purchaseId ?? t.dispatchId ?? "";
    const sourceLabel = t.purchase
      ? `${t.purchase.supplier.name}${t.purchase.invoiceNumber ? ` · ${t.purchase.invoiceNumber}` : ""}`
      : t.dispatch
        ? `${t.dispatch.declarer.name}${t.dispatch.reference ? ` · ${t.dispatch.reference}` : ""}`
        : "—";
    return {
      // "Not assigned" (2026-09-22 redesign) — free-text transporterName is genuinely optional on
      // creation (see Transport's own schema comment); an obligation can legitimately exist before
      // anyone has recorded who will carry it.
      id: t.id, seq: t.seq, transporterName: t.transporterName || "Not assigned", amount: t.amount, currency: t.currency,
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

// Every payment recorded against every Transport obligation, flattened into one list with its
// parent obligation's own context — the "Payment History" screen. Derived from
// getTransportPayableRows' OWN return value (never a second query/formula) so a payment's
// remaining-balance-at-a-glance here can never disagree with the obligation row it came from.
export type TransportPaymentHistoryRow = TransportPaymentRow & {
  transportId: string; transportSeq: number; transporterName: string; sourceLabel: string;
  originalAmount: number; outstandingAfter: number;
};

export function flattenTransportPaymentHistory(rows: TransportPayableRow[]): TransportPaymentHistoryRow[] {
  const out: TransportPaymentHistoryRow[] = [];
  for (const t of rows) {
    // Oldest-first running balance within one obligation, so "remaining balance" reads as a real
    // history (each payment's own remainder), not just today's already-fully-paid-down figure.
    const chronological = [...t.payments].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    let remaining = t.amount;
    for (const p of chronological) {
      remaining -= p.amount;
      out.push({ ...p, transportId: t.id, transportSeq: t.seq, transporterName: t.transporterName, sourceLabel: t.sourceLabel, originalAmount: t.amount, outstandingAfter: remaining });
    }
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

// THE canonical Transport totals, per currency — the ONE calculation every screen/report/export
// reads (2026-09-22 "Transport Opening Balance + connected Transport Payments"):
//
//   Total Obligation = Transport Opening Balance + Σ(Transport.amount)
//   Total Outstanding = Total Obligation − Σ(all TransportPayment.amount)
//                      = Transport Opening Balance + Σ(each obligation's own outstanding)
//
// The second form is what this function actually computes — summing each row's OWN already-
// canonical `outstanding` (never re-deriving amount/paid from scratch a second way) and adding the
// opening balance once, company-wide, never attributed to any individual Transport row (a
// per-row "Transport Opening Balance" column always reads 0 — see TransportOpeningBalance's own
// schema comment). One row per currency; a currency present in either the obligations or the
// opening balances (but not both) still gets a row, with the missing side at 0.
export type TransportCurrencyTotals = { currency: "CDF" | "USD"; openingBalance: number; transportCost: number; paid: number; outstanding: number };

export function foldTransportTotals(rows: TransportPayableRow[], openingBalances: TransportOpeningBalanceRow[]): TransportCurrencyTotals[] {
  const byCurrency = new Map<"CDF" | "USD", { transportCost: number; paid: number; outstanding: number }>();
  for (const r of rows) {
    const cur = r.currency === "USD" ? "USD" : "CDF";
    const t = byCurrency.get(cur) ?? { transportCost: 0, paid: 0, outstanding: 0 };
    t.transportCost += r.amount; t.paid += r.paid; t.outstanding += r.outstanding;
    byCurrency.set(cur, t);
  }
  const openingByCurrency = new Map(openingBalances.map((o) => [o.currency, o.amount]));
  const currencies = new Set<"CDF" | "USD">([...byCurrency.keys(), ...openingByCurrency.keys()]);
  if (currencies.size === 0) currencies.add("CDF");
  return [...currencies].sort().map((currency) => {
    const t = byCurrency.get(currency) ?? { transportCost: 0, paid: 0, outstanding: 0 };
    const openingBalance = openingByCurrency.get(currency) ?? 0;
    return { currency, openingBalance, transportCost: t.transportCost, paid: t.paid, outstanding: openingBalance + t.outstanding };
  });
}

// THE canonical Transport financial-obligation balance (2026-09-22 "System-wide Transport
// integration") — the ONE figure every OTHER system that needs "how much does Faraj currently owe
// transporters" reads: the Faraj General Report, the Dashboard's Financial Position panel. Signed
// NEGATIVE when there is an outstanding balance — the exact same convention lib/accountSigns.ts
// documents for Suppliers ("NEGATIVE = Faraj owes the supplier"), so Transport slots into a Net
// Position sum the same way every other liability already does, never a second sign convention.
// Built from foldTransportTotals (this file) — never a second sum of Transport/TransportPayment
// rows — so this can never disagree with the Transport page's own totals bar or the Transport
// Report. `count` is every obligation not yet fully paid, matching how the Dashboard's other
// Outstanding Money rows (Suppliers/Branches/Customers/Declarers) count their own open balances.
export type TransportBalance = { cdf: number; usd: number; count: number };

export async function getTransportBalance(): Promise<TransportBalance> {
  const [rows, openingBalances] = await Promise.all([getTransportPayableRows(), getTransportOpeningBalances()]);
  const totals = foldTransportTotals(rows, openingBalances);
  const cdf = -(totals.find((t) => t.currency === "CDF")?.outstanding ?? 0);
  const usd = -(totals.find((t) => t.currency === "USD")?.outstanding ?? 0);
  return { cdf, usd, count: rows.filter((r) => r.status !== "paid").length };
}

// A single transporter's own statement — the Transport counterpart to getSupplierStatement/
// getBranchStatement/getCustomerStatement/getDeclarerStatement (lib/statementBuilders.ts), reusing
// the SAME running-balance-ledger convention (opening line, one row per transaction, a running
// balance column, closing balance) rather than a byte-identical shared function: those builders
// are written around a real relational PARTY (Supplier/Branch/Customer/Declarer, each with its own
// opening-balance row and multi-currency ledger); a transporter here is free text
// (Transport.transporterName — there is no Transporter entity in the schema, matching
// DeclarerDispatch.driverName's own established "no dedicated entity" convention), matched
// case-insensitively, and every Transport row is already single-currency.
//
// Deliberately does NOT fold in the company-wide TransportOpeningBalance: that figure has no
// natural allocation to one specific transporter (see TransportOpeningBalance's own schema
// comment — "never attributed to any individual Transport row") — folding the WHOLE company
// opening balance into every transporter's own statement would let it be double-, triple-, or
// N-times-counted the moment more than one transporter exists. A transporter's statement therefore
// closes on exactly what THAT transporter is still owed for, which is also exactly their own
// contribution to the company-wide Transport Outstanding total (foldTransportTotals) — nothing is
// lost, it simply isn't re-attributed to the wrong place.
// description is exactly "Transport Cost" or "Transport Payment" (§13) — which obligation and
// which method/reference are their own fields (obligationNumber/reference), never blended into
// the description text.
export type TransporterStatementLine = {
  date: string; description: "Transport Cost" | "Transport Payment"; obligationNumber: string; reference: string;
  debit: number; credit: number; balance: number; transportId: string;
};
export type TransporterStatement = {
  transporterName: string; currency: "CDF" | "USD"; lines: TransporterStatementLine[];
  totalCost: number; totalPaid: number; closingBalance: number;
};

export function buildTransporterStatement(transporterName: string, rows: TransportPayableRow[]): TransporterStatement[] {
  const own = rows.filter((r) => r.transporterName.trim().toLowerCase() === transporterName.trim().toLowerCase());
  const byCurrency = new Map<string, TransportPayableRow[]>();
  for (const r of own) byCurrency.set(r.currency, [...(byCurrency.get(r.currency) ?? []), r]);
  return [...byCurrency.entries()].map(([currency, currencyRows]) => {
    type RawLine = Omit<TransporterStatementLine, "balance">;
    const raw: RawLine[] = [];
    for (const r of currencyRows) {
      raw.push({ date: r.date, description: "Transport Cost", obligationNumber: transportNumber(r.seq), reference: r.reference, debit: r.amount, credit: 0, transportId: r.id });
      for (const p of r.payments) raw.push({ date: p.date, description: "Transport Payment", obligationNumber: transportNumber(r.seq), reference: p.referenceNumber, debit: 0, credit: p.amount, transportId: r.id });
    }
    raw.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    let running = 0;
    const lines: TransporterStatementLine[] = raw.map((l) => {
      running += l.debit - l.credit;
      return { ...l, balance: running };
    });
    return {
      transporterName, currency: currency as "CDF" | "USD", lines,
      totalCost: currencyRows.reduce((a, r) => a + r.amount, 0),
      totalPaid: currencyRows.reduce((a, r) => a + r.paid, 0),
      closingBalance: currencyRows.reduce((a, r) => a + r.outstanding, 0),
    };
  });
}

// Shared client+server validation for the ONE explicit Transport rule that differs from Supplier/
// Branch payments (which deliberately allow overshooting into a credit — see
// computeBranchPaymentEffect's own comment): a Transport Payment may NEVER exceed the obligation's
// remaining outstanding balance. Pure — no database — so the payment form can show the same
// rejection reason the server will give before ever submitting.
export function transportPaymentAmountError(amount: number, outstanding: number): string | null {
  if (!Number.isFinite(amount) || amount <= 0) return "Payment amount must be greater than zero.";
  // A tiny epsilon absorbs float residue (e.g. 0.1 + 0.2 rounding) without opening the door to a
  // real overpayment — never Math.abs(), never clamped silently.
  if (amount > outstanding + 1e-6) return "Payment amount cannot exceed the remaining outstanding balance.";
  return null;
}
