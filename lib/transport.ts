// Transport is a SEPARATE financial obligation from its source Supplier Purchase or Declarer
// Dispatch (2026-09-20 "Correct Transport Workflow" — replaces the earlier
// transportCost/transportCurrency fields that folded transport into those records directly). This
// file is the read-side counterpart to the Transport/TransportPayment models (schema.prisma) and
// the createTransport/createTransportPayment actions (app/actions.ts): it powers the "Transport
// Payable" list screen, the same way lib/metrics.ts's supplierPaymentStatus/getSuppliersWithBalances
// power the Supplier one. Outstanding/paid/status are always COMPUTED live here from Transport.amount
// minus the sum of its TransportPayments — never stored — mirroring this app's "compute, don't
// store" convention used everywhere else (Available Cash, Outstanding Supplier Balance, etc.).
import { resolveRate, validRate, getActiveFinanceRate, emptyRateUsage, tallyRate, type RateUsage, type ResolvedRate } from "./rateResolution";
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { transportNameEditable } from "./transportEdit";
import { fmtDateInput, declarerDispatchNumber } from "./format";
import { lineTransportPerUnit } from "./lineTransport";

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
  // Approval lifecycle (2026-10-01), identical to SupplierPayment's: "pending" until approved, then
  // "approved" + locked. Optional only so a row built before the lifecycle existed (a historical
  // snapshot, a pure-function test fixture) reads as what it always was — immediately effective,
  // i.e. approved + locked.
  status?: string; locked?: boolean; version?: number; seq?: number;
  // Optional bank / transaction charges paid on top of this payment (2026-10-30) — booked as their own expense at approval, never part of `amount`.
  charges?: number; chargesCurrency?: string;
  // Branch-paid (2026-12-03): the branch whose own money paid it (reduces that branch's outstanding, no company cash); absent/null = company cash.
  branchId?: string | null; branchName?: string | null; affectsBranchBalance?: boolean;
  // CDF per 1 USD saved on this payment (2026-12-08); null / absent = no recorded rate.
  exchangeRate?: number | null;
  // Set only when this payment was reassigned to a driver other than its obligation's (2026-12-10). Absent / null = the obligation's driver.
  payeeDriverId?: string | null; payeeDriverName?: string | null; payeeDriverNo?: string | null;
};
const payeeOf = (p: { driver?: { id: string; name: string; driverNo: string } | null }) => ({ payeeDriverId: p.driver?.id ?? null, payeeDriverName: p.driver?.name ?? null, payeeDriverNo: p.driver?.driverNo ?? null });
const PAYEE_SELECT = { select: { id: true, name: true, driverNo: true } } as const;

// THE rule for which saved payments count toward balances, Available Cash and statements: approved
// ones only — the same policy Supplier Payments follow (a pending payment moves nothing).
// What can still be paid on an obligation: its effective outstanding minus payments already saved
// but awaiting approval (reserved, so pending payments can never together overpay it).
export function transportRoom(r: { outstanding: number; pendingPaid?: number }): number {
  return r.outstanding - (r.pendingPaid ?? 0);
}

export function transportPaymentNumber(seq: number): string {
  return `TP-${1000 + seq}`;
}

// The Transport Transactions page's saved-payment table: ONE list holding both statuses (pending and
// approved, each with its own badge; `pending`/`approved` are the same rows split by status), built from
// the one getTransportPayableRows read. Only saved payments appear (never an
// obligation, never an unpaid cost); a row with no status is a historical one and reads as approved.
// Newest first within each view, then by id so the order is stable.
export type SavedTransportPayment = TransportPaymentRow & {
  status: "pending" | "approved"; locked: boolean; version: number; seq: number;
  transportId: string; transportSeq: number; transporterName: string; driverName: string | null; sourceLabel: string;
  transportAmount: number; transportPaid: number; /* approved payments only */ transportRoom: number; transportCurrency: string;
};
export function splitSavedTransportPayments(rows: TransportPayableRow[]): { all: SavedTransportPayment[]; pending: SavedTransportPayment[]; approved: SavedTransportPayment[] } {
  const all: SavedTransportPayment[] = [];
  for (const t of rows) {
    for (const p of t.payments) {
      const approved = isApprovedTransportPayment(p);
      all.push({
        ...p, status: approved ? "approved" : "pending", locked: p.locked ?? approved, version: p.version ?? 1, seq: p.seq ?? 0,
        // A reassigned payment is listed (and exported, searched) under the driver it now belongs to.
        transportId: t.id, transportSeq: t.seq, transporterName: p.payeeDriverName ?? t.transporterName, driverName: p.payeeDriverName ?? t.driverName, sourceLabel: t.sourceLabel,
        transportAmount: t.amount, transportPaid: t.paid, transportRoom: transportRoom(t), transportCurrency: t.currency,
      });
    }
  }
  all.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : b.id.localeCompare(a.id)));
  return { all, pending: all.filter((p) => p.status === "pending"), approved: all.filter((p) => p.status === "approved") };
}

export function isApprovedTransportPayment(p: { status?: string }): boolean {
  return (p.status ?? "approved") === "approved";
}

export function transportNumber(seq: number): string {
  return `TR-${1000 + seq}`;
}

// Transport Opening Balance (2026-09-22) — see TransportOpeningBalance's own schema comment. One
// row per currency; a currency with no row at all has no opening balance (0), same convention as
// every other opening-balance reader in this app (no row = nothing owed yet).
export type TransportOpeningBalanceRow = { id: string; currency: "CDF" | "USD"; amount: number; effectiveDate: string; notes: string };

// Every "Other" payment to a driver (DriverPayment) with its driver, newest first — the ONE read behind the Pay Transport form's
// balances, the Saved Payments list, the Drivers List and the Dashboard transport balance (2026-10-29).
export async function getDriverOtherPayments(): Promise<DriverOtherPaymentRow[]> {
  const rows = await prisma.driverPayment.findMany({ orderBy: [{ date: "desc" }, { seq: "desc" }], include: { driver: { select: { name: true, driverNo: true } }, createdBy: { select: { name: true } }, branch: { select: { name: true } } } });
  return rows.map((p) => ({
    branchId: p.branchId, branchName: p.branch?.name ?? null, affectsBranchBalance: p.affectsBranchBalance,
    id: p.id, seq: p.seq, driverId: p.driverId, driverName: p.driver.name, driverNo: p.driver.driverNo,
    amount: p.amount, currency: p.currency === "USD" ? "USD" : "CDF", exchangeRate: p.exchangeRate, date: fmtDateInput(p.date), method: p.method, referenceNumber: p.referenceNumber, notes: p.notes,
    status: p.status, locked: p.locked, version: p.version, charges: p.charges, chargesCurrency: p.chargesCurrency, appliedToOutstanding: p.appliedToOutstanding, excessOwed: p.excessOwed, createdByName: p.createdBy?.name ?? "—",
  }));
}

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
// "unlinked" (2026-09-26 historical-data audit): the Transport's source Purchase / Declarer Dispatch
// was later hard-deleted — Transport.purchaseId/dispatchId are onDelete: SetNull precisely so the
// obligation and its payments survive as a real historical record (see the model's own comment).
// Such a row is displayed as unlinked history, never relabelled as a dispatch or given an invented
// reference; scripts/reconcile-transport-history.ts reports each one (T3) for review.
export type TransportSourceType = "purchase" | "goods_received" | "dispatch" | "unlinked";
export const TRANSPORT_SOURCE_LABEL: Record<TransportSourceType, string> = { purchase: "Purchase", goods_received: "Goods Received", dispatch: "Declarer Dispatch", unlinked: "Unlinked (source deleted)" };
export function transportSourceType(t: { purchase: { goodsReceiptId: string | null } | null; dispatch: unknown | null }): TransportSourceType {
  if (t.purchase) return t.purchase.goodsReceiptId ? "goods_received" : "purchase";
  return t.dispatch ? "dispatch" : "unlinked";
}

export type TransportPayableRow = {
  id: string; seq: number; transporterName: string; amount: number; currency: string; date: string; reference: string; notes: string;
  // paid = Σ APPROVED payments only (so outstanding is the real, effective balance); pendingPaid =
  // Σ saved-but-unapproved payments, which reserve room against over-payment but move no balance.
  paid: number; pendingPaid?: number; outstanding: number; status: TransportPaymentStatus;
  sourceType: TransportSourceType; sourceId: string; sourceLabel: string;
  // Who the source belongs to — lets the Transport report filter by supplier/declarer.
  sourceSupplierId: string | null; sourceDeclarerId: string | null;
  // The Managed Driver (2026-09-25 "unified driver / dispatch / transport workflow") — resolved
  // through the EXISTING relationship Transport → DeclarerDispatch.driverId → Driver, never a
  // second driver column on Transport. null for a Purchase-sourced obligation or a dispatch that
  // genuinely has no driver (historical rows are never guessed). When present, `transporterName`
  // above IS this driver's name; the free-text name the row was recorded with stays available as
  // `recordedTransporterName` (a Purchase's transporter, or a pre-driver dispatch's).
  driverId: string | null; driverName: string | null; driverNo: string | null;
  recordedTransporterName: string;
  // The source dispatch's own number/date (DD-xxxx) so the Transport screens can show/search it,
  // and its REAL approval state (DeclarerDispatch.status: pending | approved). Transport itself
  // has no approval lifecycle (see its schema comment) — this is the source's, never a fabricated
  // one; null for a purchase-sourced obligation.
  dispatchSeq: number | null; dispatchDate: string | null; dispatchStatus: string | null;
  createdByName: string;
  // The exchange rate (CDF per 1 USD) stored on the obligation's SOURCE record — DeclarerDispatch.exchangeRate (captured at approval) or
  // SupplierPurchase.exchangeRate (snapshotted at entry). null = none was recorded (never filled in). Read only by the General Report's historical valuation.
  sourceExchangeRate?: number | null;
  payments: TransportPaymentRow[];
};

// How the Transporter column resolves (2026-09-25): the source dispatch's driver wins; otherwise
// the free-text name the obligation was recorded with; otherwise "Not assigned" — the exact same
// fallback as before for every row that has neither. Pure, so the rule is testable.
//
// WHICH driver name (historical-attribution audit, 2026-09-25): the dispatch's OWN driverName/
// driverNo SNAPSHOT — the fields the schema documents as "what was true at dispatch time", written
// from the real Driver row by the dispatch actions and preserved when the Driver is later renamed
// or deleted (driverId → SetNull). Every other dispatch surface (table, detail, print) shows that
// snapshot, so the Transport screens must agree with them, never with a live join. The live Driver
// row supplies only the id (the profile link) and a fallback name for a dispatch that somehow has
// a driverId but an empty snapshot. A driver change on a PENDING dispatch rewrites that snapshot
// (updateDeclarerDispatch — approved/locked dispatches can't be edited), and its Transport follows,
// exactly as the dispatch's own screens do; payments stay on their Transport row regardless.
export function resolveTransporterName(driverName: string | null | undefined, recordedTransporterName: string): string {
  return driverName?.trim() || recordedTransporterName.trim() || "Not assigned";
}
export function dispatchDriverSnapshot(dispatch: { driverName: string; driverNo: string; driver: { id: string; name: string; driverNo: string } | null } | null | undefined): { driverId: string | null; driverName: string | null; driverNo: string | null } {
  if (!dispatch) return { driverId: null, driverName: null, driverNo: null };
  const name = dispatch.driverName.trim() || dispatch.driver?.name.trim() || null;
  const no = dispatch.driverNo.trim() || dispatch.driver?.driverNo.trim() || null;
  return { driverId: dispatch.driver?.id ?? null, driverName: name, driverNo: name ? no : null };
}

// One list, sourced from BOTH Supplier Purchase and Declarer Dispatch Transport records — the
// Transport Payable screen shows every transport obligation company-wide regardless of which side
// created it, exactly like the Payments screen already lists Supplier and Declarer payments
// side-by-side despite coming from different source transactions.
// `range` narrows by the Transport's OWN date (the obligation); its payments are always ALL the
// payments recorded against it, whenever they were made — paid/outstanding are a current-state
// fact about that obligation, never a partial-period figure.
//
// APPROVED-SOURCE RULE (2026-10-29): a Transport that belongs to a Declarer Dispatch counts only once that dispatch is APPROVED — a
// pending (draft/unapproved) dispatch's obligation is excluded here, and this is the one read every driver balance, Transport page,
// report, dashboard and balance total is built from. Purchase-sourced and unlinked-history rows are unchanged.
export const APPROVED_SOURCE_WHERE: Prisma.TransportWhereInput = { OR: [{ dispatchId: null }, { dispatch: { status: "approved" } }] };
export async function getTransportPayableRows(range?: { from: Date; to: Date }): Promise<TransportPayableRow[]> {
  const rows = await prisma.transport.findMany({
    where: range ? { AND: [APPROVED_SOURCE_WHERE, { date: { gte: range.from, lt: range.to } }] } : APPROVED_SOURCE_WHERE,
    orderBy: { date: "desc" },
    include: {
      payments: { orderBy: { date: "desc" }, include: { createdBy: { select: { name: true } }, branch: { select: { name: true } }, driver: PAYEE_SELECT } },
      purchase: { select: { id: true, invoiceNumber: true, supplierId: true, goodsReceiptId: true, exchangeRate: true, supplier: { select: { name: true } } } },
      dispatch: { select: { id: true, seq: true, date: true, status: true, reference: true, declarerId: true, exchangeRate: true, driverName: true, driverNo: true, declarer: { select: { name: true } }, driver: { select: { id: true, name: true, driverNo: true } } } },
      createdBy: { select: { name: true } },
    },
  });
  return rows.map((t) => {
    const driver = dispatchDriverSnapshot(t.dispatch);
    const paid = t.payments.filter(isApprovedTransportPayment).reduce((a, p) => a + p.amount, 0);
    const pendingPaid = t.payments.filter((p) => !isApprovedTransportPayment(p)).reduce((a, p) => a + p.amount, 0);
    const outstanding = t.amount - paid;
    const sourceType = transportSourceType(t);
    const sourceId = t.purchaseId ?? t.dispatchId ?? "";
    const sourceLabel = t.purchase
      ? `${t.purchase.supplier.name}${t.purchase.invoiceNumber ? ` · ${t.purchase.invoiceNumber}` : ""}`
      : t.dispatch
        ? `${t.dispatch.declarer.name}${t.dispatch.reference ? ` · ${t.dispatch.reference}` : ""}`
        : "—";
    return {
      // "Not assigned" (2026-09-22 redesign) — free-text transporterName is genuinely optional on
      // creation (see Transport's own schema comment); an obligation can legitimately exist before
      // anyone has recorded who will carry it. Since 2026-09-25 the source dispatch's Managed
      // Driver resolves first (resolveTransporterName) — see the row type's own comment.
      id: t.id, seq: t.seq, transporterName: resolveTransporterName(driver.driverName, t.transporterName), amount: t.amount, currency: t.currency,
      date: fmtDateInput(t.date), reference: t.reference, notes: t.notes,
      paid, pendingPaid, outstanding, status: transportPaymentStatus(t.amount, paid),
      sourceType, sourceId, sourceLabel, sourceSupplierId: t.purchase?.supplierId ?? null, sourceDeclarerId: t.dispatch?.declarerId ?? null,
      driverId: driver.driverId, driverName: driver.driverName, driverNo: driver.driverNo,
      recordedTransporterName: t.transporterName,
      dispatchSeq: t.dispatch?.seq ?? null, dispatchDate: t.dispatch ? fmtDateInput(t.dispatch.date) : null, dispatchStatus: t.dispatch?.status ?? null,
      createdByName: t.createdBy?.name ?? "—",
      sourceExchangeRate: t.dispatch ? t.dispatch.exchangeRate : t.purchase ? t.purchase.exchangeRate : null,
      payments: t.payments.map((p) => ({
        id: p.id, amount: p.amount, currency: p.currency, date: fmtDateInput(p.date),
        method: p.method, referenceNumber: p.referenceNumber, notes: p.notes, createdByName: p.createdBy?.name ?? "—",
        status: p.status, locked: p.locked, version: p.version, seq: p.seq, charges: p.charges, chargesCurrency: p.chargesCurrency, exchangeRate: p.exchangeRate,
        branchId: p.branchId, branchName: p.branch?.name ?? null, affectsBranchBalance: p.affectsBranchBalance, ...payeeOf(p),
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
    const chronological = t.payments.filter(isApprovedTransportPayment).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    let remaining = t.amount;
    for (const p of chronological) {
      remaining -= p.amount;
      out.push({ ...p, transportId: t.id, transportSeq: t.seq, transporterName: p.payeeDriverName ?? t.transporterName, sourceLabel: t.sourceLabel, originalAmount: t.amount, outstandingAfter: remaining });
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
// `otherApplied` / `otherBeyondOwed` (2026-10-29, net-balance rule 2026-10-30): approved "Other" driver payments split into the part that reduced a
// positive balance and the part beyond what was owed. BOTH are payments and BOTH are subtracted from Outstanding (true net balance: a negative
// company/driver figure = overpaid, a driver credit); `otherBeyondOwed` is informational and is never added or subtracted a second time.
// Both 0 unless the optional `other` argument is passed.
export type TransportCurrencyTotals = { currency: "CDF" | "USD"; openingBalance: number; transportCost: number; paid: number; outstanding: number; otherApplied: number; otherBeyondOwed: number };

export function foldTransportTotals(rows: TransportPayableRow[], openingBalances: TransportOpeningBalanceRow[], other: DriverOtherAmounts[] = []): TransportCurrencyTotals[] {
  const byCurrency = new Map<"CDF" | "USD", { transportCost: number; paid: number; outstanding: number }>();
  for (const r of rows) {
    const cur = r.currency === "USD" ? "USD" : "CDF";
    const t = byCurrency.get(cur) ?? { transportCost: 0, paid: 0, outstanding: 0 };
    t.transportCost += r.amount; t.paid += r.paid; t.outstanding += r.outstanding;
    byCurrency.set(cur, t);
  }
  const openingByCurrency = new Map(openingBalances.map((o) => [o.currency, o.amount]));
  const otherByCurrency = new Map<"CDF" | "USD", { applied: number; excess: number }>();
  for (const o of other) { const t = otherByCurrency.get(o.currency) ?? { applied: 0, excess: 0 }; t.applied += o.applied; t.excess += o.excess; otherByCurrency.set(o.currency, t); }
  const currencies = new Set<"CDF" | "USD">([...byCurrency.keys(), ...openingByCurrency.keys(), ...[...otherByCurrency].filter(([, v]) => v.applied !== 0 || v.excess !== 0).map(([k]) => k)]);
  if (currencies.size === 0) currencies.add("CDF");
  return [...currencies].sort().map((currency) => {
    const t = byCurrency.get(currency) ?? { transportCost: 0, paid: 0, outstanding: 0 };
    const openingBalance = openingByCurrency.get(currency) ?? 0;
    const o = otherByCurrency.get(currency) ?? { applied: 0, excess: 0 };
    return { currency, openingBalance, transportCost: t.transportCost, paid: t.paid, outstanding: openingBalance + t.outstanding - o.applied - o.excess, otherApplied: o.applied, otherBeyondOwed: o.excess };
  });
}

// Per-DRIVER transport totals (2026-09-25 "unified driver / dispatch / transport workflow"), one
// row per driver per currency — NEVER blended across currencies. Folds each row's OWN already-
// canonical amount/paid/outstanding (getTransportPayableRows), exactly like foldTransportTotals
// does company-wide; never a second sum of Transport/TransportPayment rows. Only rows that
// resolve to a Managed Driver are counted (a Purchase's free-text transporter or a driverless
// dispatch has no driver to attribute to). No opening balance here: the company-wide Transport
// Opening Balance has no per-driver allocation (see buildTransporterStatement's own comment).
// `jobs` = the number of Transport obligations, which is NOT necessarily the driver's dispatch
// count — a dispatch may carry its line-allocated Transport plus standalone ones (Transport's own
// schema comment), so the two are always reported separately.
export type DriverTransportTotals = {
  driverId: string; driverName: string; driverNo: string; currency: "CDF" | "USD";
  jobs: number; transportCost: number; paid: number; outstanding: number;
};

// THE driver a payment belongs to: the one it was reassigned to, else its obligation's.
export const transportPaymentDriverId = (r: { driverId: string | null }, p: { payeeDriverId?: string | null }): string | null => p.payeeDriverId ?? r.driverId;

// The transport COST stays with the obligation's driver; each approved PAYMENT counts for its own driver (they differ only after a reassignment),
// exactly once — so the sum over all drivers is the same either way.
export function foldTransportByDriver(rows: TransportPayableRow[]): DriverTransportTotals[] {
  const byKey = new Map<string, DriverTransportTotals>();
  const bucket = (driverId: string, driverName: string, driverNo: string, currency: "CDF" | "USD") => {
    const key = `${driverId}:${currency}`;
    const t = byKey.get(key) ?? { driverId, driverName, driverNo, currency, jobs: 0, transportCost: 0, paid: 0, outstanding: 0 };
    byKey.set(key, t);
    return t;
  };
  for (const r of rows) {
    const currency: "CDF" | "USD" = r.currency === "USD" ? "USD" : "CDF";
    const moved = (r.payments ?? []).filter((p) => isApprovedTransportPayment(p) && !!p.payeeDriverId && p.payeeDriverId !== r.driverId);
    if (r.driverId) {
      const t = bucket(r.driverId, r.driverName ?? "", r.driverNo ?? "", currency);
      const movedAway = moved.reduce((a, p) => a + p.amount, 0);
      t.jobs += 1; t.transportCost += r.amount; t.paid += r.paid - movedAway; t.outstanding += r.outstanding + movedAway;
    }
    for (const p of moved) {
      const t = bucket(p.payeeDriverId!, p.payeeDriverName ?? "", p.payeeDriverNo ?? "", currency);
      t.paid += p.amount; t.outstanding -= p.amount;
    }
  }
  return [...byKey.values()].sort((a, b) => a.driverName.localeCompare(b.driverName) || a.currency.localeCompare(b.currency));
}

// One driver's own opening balance (2026-09-26 "move Driver Opening Balance into the Driver Edit
// form") — the DriverOpeningBalance row, per currency; amountCdf/amountUsd default to 0 when the
// driver has no opening-balance row at all (never null-vs-0 ambiguity). Completely separate from
// the COMPANY-WIDE TransportOpeningBalance (a different model — see that one's own comment on why
// it is never attributed to any individual row); this one belongs to exactly one Driver.
export type DriverOpeningBalance = { amountCdf: number; amountUsd: number };

// The display form of a driver's opening balance (2026-09-26) — adds the effective date/notes
// `applyDriverOpeningBalance` itself never needs, so a client component (Drivers List, Pay
// Transport) can hold and re-edit the exact row lib/drivers.ts reads from the database, without
// importing that server-only module (it wraps prisma) into client code.
export type DriverOpeningBalanceRow = DriverOpeningBalance & { effectiveDate: string; notes: string };

// `otherApplied` / `otherBeyondOwed` (2026-10-29 "Other" payments, DriverPayment; net-balance rule 2026-10-30): the part of the driver's APPROVED Other
// payments that reduced what was owed, and the part beyond it. Both are already inside `outstanding` (applied + beyond = the full payment). Both 0 when none.
export type DriverBalanceTotals = DriverTransportTotals & { openingBalance: number; otherApplied: number; otherBeyondOwed: number };

// ---- "Other" payments to a driver (DriverPayment, 2026-10-29) ----
// THE split of one Other payment, in one place (stored for audit at approval). `applied` = the part that reduced a positive balance (never below
// zero); `excess` = whatever is left — the whole amount when nothing is owed — i.e. the part beyond what was owed. Since 2026-10-30 BOTH parts are
// payments that reduce the net balance (the whole amount is subtracted once; a negative result = overpaid), the split no longer changes any balance.
// Pure; always applied + excess === amount; never Math.abs(), never a negative part.
export function allocateDriverPayment(outstanding: number, amount: number): { applied: number; excess: number } {
  if (!Number.isFinite(amount) || amount <= 0) return { applied: 0, excess: 0 };
  const owed = Number.isFinite(outstanding) && outstanding > 0 ? outstanding : 0;
  const applied = Math.min(amount, owed);
  return { applied, excess: amount - applied };
}
export type DriverOtherPaymentRow = {
  id: string; seq: number; driverId: string; driverName: string; driverNo: string;
  amount: number; currency: "CDF" | "USD"; date: string; method: string; referenceNumber: string; notes: string;
  status: string; locked: boolean; version: number;
  charges: number; chargesCurrency: string; // optional bank / transaction charges (2026-10-30)
  branchId: string | null; branchName: string | null; affectsBranchBalance: boolean; // branch-paid (2026-12-03)
  exchangeRate?: number | null; // CDF per 1 USD saved on the payment (2026-12-08)
  // The allocation snapshot — both 0 until the payment is approved.
  appliedToOutstanding: number; excessOwed: number; createdByName: string;
};
export function driverPaymentNumber(seq: number): string { return `DPY-${1000 + seq}`; }
export type DriverOtherAmounts = { driverId: string; currency: "CDF" | "USD"; applied: number; excess: number };
// Only APPROVED payments count (a pending one moves no balance), one entry per driver per currency.
export function foldDriverOtherPayments(payments: Pick<DriverOtherPaymentRow, "driverId" | "currency" | "status" | "appliedToOutstanding" | "excessOwed">[]): DriverOtherAmounts[] {
  const m = new Map<string, DriverOtherAmounts>();
  for (const p of payments) {
    if (p.status !== "approved") continue;
    const key = `${p.driverId}:${p.currency}`; const t = m.get(key) ?? { driverId: p.driverId, currency: p.currency, applied: 0, excess: 0 };
    t.applied += p.appliedToOutstanding; t.excess += p.excessOwed; m.set(key, t);
  }
  return [...m.values()];
}

// THE canonical driver Outstanding formula (2026-09-26):
//
//   Outstanding = Opening Balance + Transport Costs − Transport Payments
//
// applied per currency to `totals` (one driver's own rows from foldTransportByDriver, already
// transportCost/paid/outstanding = transportCost − paid). Pure — no DB access — so it composes
// with any source of `totals`/`opening` and is independently testable. A currency where the driver
// has an opening balance but no Transport activity at all still gets its own row (jobs: 0,
// transportCost: 0, paid: 0) so a carried-forward balance is never silently dropped; a currency
// with Transport activity but a zero opening balance is returned exactly as `foldTransportByDriver`
// computed it (outstanding unchanged). Never combines CDF and USD; never mutates `totals`.
//
// "OTHER" PAYMENTS (2026-10-29): the optional 4th argument carries this driver's APPROVED DriverPayment amounts per currency
// (foldDriverOtherPayments); Outstanding = Opening Balance + Transport Costs − Transport Payments − OtherApplied − OtherBeyondOwed (the whole
// Other payment), so it can go NEGATIVE (overpaid / driver credit). Omitted (every pre-existing caller/test) → both 0 and nothing changes.
export function applyDriverOpeningBalance(totals: DriverTransportTotals[], opening: DriverOpeningBalance | null, driver: { id: string; name: string; driverNo: string }, other: DriverOtherAmounts[] = []): DriverBalanceTotals[] {
  const byCurrency = new Map<"CDF" | "USD", DriverBalanceTotals>();
  for (const t of totals) byCurrency.set(t.currency, { ...t, openingBalance: 0, otherApplied: 0, otherBeyondOwed: 0 });
  const openings: [ "CDF" | "USD", number ][] = [["CDF", opening?.amountCdf ?? 0], ["USD", opening?.amountUsd ?? 0]];
  const blank = (currency: "CDF" | "USD"): DriverBalanceTotals => ({ driverId: driver.id, driverName: driver.name, driverNo: driver.driverNo, currency, jobs: 0, transportCost: 0, paid: 0, outstanding: 0, openingBalance: 0, otherApplied: 0, otherBeyondOwed: 0 });
  for (const [currency, amount] of openings) {
    if (amount === 0 && !byCurrency.has(currency)) continue;
    const existing = byCurrency.get(currency) ?? blank(currency);
    existing.openingBalance = amount;
    existing.outstanding = amount + existing.transportCost - existing.paid;
    byCurrency.set(currency, existing);
  }
  for (const o of other) {
    if (o.driverId !== driver.id || (o.applied === 0 && o.excess === 0)) continue;
    const existing = byCurrency.get(o.currency) ?? blank(o.currency);
    existing.otherApplied += o.applied; existing.otherBeyondOwed += o.excess;
    // TRUE NET BALANCE (2026-10-30, owner decision — reverses the 2026-10-29 "excess is owed to the driver" rule): the WHOLE approved Other payment is a
    // payment, so Outstanding = Opening + Transport costs − approved Transport payments − ALL approved Other payments (applied + beyond-owed). Positive =
    // owed to the driver, zero = settled, NEGATIVE = overpaid (driver credit); never capped at zero. `otherBeyondOwed` is the part of Other payments that
    // exceeded what was owed when approved — already inside Outstanding (it is why the balance can be negative); informational, never added again.
    existing.outstanding = existing.openingBalance + existing.transportCost - existing.paid - existing.otherApplied - existing.otherBeyondOwed;
    byCurrency.set(o.currency, existing);
  }
  return [...byCurrency.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

// One Transport obligation in full (2026-09-25 Transport Details view): the same canonical
// paid/outstanding/status rule as the list (transportPaymentStatus), plus its source's own goods
// lines so the screen can show where the amount came from. For a dispatch's line-allocated
// Transport, each line's Transport / Unit is lineTransportPerUnit(stored line amount ÷ quantity)
// — the canonical inverse, display only; nothing here recomputes or rewrites the stored amount.
export type TransportDetail = {
  id: string; seq: number; transporterName: string; amount: number; currency: "CDF" | "USD"; date: string; reference: string; notes: string;
  paid: number; pendingPaid: number; outstanding: number; status: TransportPaymentStatus; lineAllocated: boolean;
  driverId: string | null; driverName: string | null; driverNo: string | null; driverStatus: string | null;
  sourceType: TransportSourceType; sourceLabel: string; sourceNumber: string | null; sourceDate: string | null; sourceId: string;
  // The source dispatch's real approval state (pending | approved); null for a purchase.
  sourceApproval: string | null;
  declarerName: string | null; supplierName: string | null;
  // The source's goods: quantity, unit cost, value and (dispatch lines only) each line's own
  // transport, in the line's own currency. Empty for a purchase with no product lines.
  totalQuantity: number;
  // Transport / Unit across the whole obligation — only when every line shares the same per-unit
  // figure (or there is one line); null when it varies by line (each line shows its own).
  transportPerUnit: number | null;
  lines: { productName: string; quantity: number; unitCost: number; currency: string; value: number; transportCost: number; transportPerUnit: number }[];
  payments: TransportPaymentRow[];
  createdByName: string;
  // 2026-11-23 (additive): the recorded free-text name and whether it may be edited (lib/transportEdit.ts) — display / form only.
  recordedTransporterName: string; nameEditable: boolean;
};

export async function getTransportDetail(id: string): Promise<TransportDetail | null> {
  const t = await prisma.transport.findUnique({
    where: { id },
    include: {
      payments: { orderBy: { date: "desc" }, include: { createdBy: { select: { name: true } }, branch: { select: { name: true } }, driver: PAYEE_SELECT } },
      purchase: { select: { id: true, invoiceNumber: true, date: true, goodsReceiptId: true, supplier: { select: { name: true } }, lines: { select: { productName: true, quantity: true, unitCost: true, transportCost: true }, orderBy: { id: "asc" } } , currency: true } },
      dispatch: { select: { id: true, seq: true, date: true, status: true, reference: true, driverName: true, driverNo: true, declarer: { select: { name: true } }, driver: { select: { id: true, name: true, driverNo: true, status: true } }, lines: { select: { quantity: true, unitCost: true, currency: true, transportCost: true, product: { select: { name: true } } } } } },
      createdBy: { select: { name: true } },
    },
  });
  if (!t) return null;
  const paid = t.payments.filter(isApprovedTransportPayment).reduce((a, p) => a + p.amount, 0);
  const pendingPaid = t.payments.filter((p) => !isApprovedTransportPayment(p)).reduce((a, p) => a + p.amount, 0);
  const driver = dispatchDriverSnapshot(t.dispatch);
  const sourceType = transportSourceType(t);
  const rawLines = t.dispatch
    ? t.dispatch.lines.map((l) => ({ productName: l.product.name, quantity: l.quantity, unitCost: l.unitCost, currency: l.currency, transportCost: t.lineAllocated ? l.transportCost : 0 }))
    : (t.purchase?.lines ?? []).map((l) => ({ productName: l.productName, quantity: l.quantity, unitCost: l.unitCost, currency: t.purchase!.currency, transportCost: t.lineAllocated ? l.transportCost : 0 }));
  const lines = rawLines.map((l) => ({ ...l, value: l.quantity * l.unitCost, transportPerUnit: lineTransportPerUnit(l.transportCost, l.quantity) }));
  const totalQuantity = lines.reduce((a, l) => a + l.quantity, 0);
  const perUnits = [...new Set(lines.filter((l) => l.transportCost > 0).map((l) => l.transportPerUnit))];
  const transportPerUnit = t.lineAllocated && perUnits.length === 1 ? perUnits[0] : (t.lineAllocated ? null : (totalQuantity > 0 ? lineTransportPerUnit(t.amount, totalQuantity) : null));
  return {
    id: t.id, seq: t.seq, transporterName: resolveTransporterName(driver.driverName, t.transporterName), amount: t.amount, currency: t.currency === "USD" ? "USD" : "CDF",
    date: fmtDateInput(t.date), reference: t.reference, notes: t.notes, recordedTransporterName: t.transporterName, nameEditable: transportNameEditable({ lineAllocated: t.lineAllocated, driverName: driver.driverName }),
    paid, pendingPaid, outstanding: t.amount - paid, status: transportPaymentStatus(t.amount, paid), lineAllocated: t.lineAllocated,
    driverId: driver.driverId, driverName: driver.driverName, driverNo: driver.driverNo, driverStatus: t.dispatch?.driver?.status ?? null,
    sourceType,
    sourceLabel: t.purchase ? `${t.purchase.supplier.name}${t.purchase.invoiceNumber ? ` · ${t.purchase.invoiceNumber}` : ""}` : t.dispatch ? `${t.dispatch.declarer.name}${t.dispatch.reference ? ` · ${t.dispatch.reference}` : ""}` : "—",
    sourceNumber: t.dispatch ? declarerDispatchNumber(t.dispatch.seq) : (t.purchase?.invoiceNumber || null),
    sourceDate: t.dispatch ? fmtDateInput(t.dispatch.date) : t.purchase ? fmtDateInput(t.purchase.date) : null,
    sourceId: t.purchaseId ?? t.dispatchId ?? "",
    sourceApproval: t.dispatch?.status ?? null,
    declarerName: t.dispatch?.declarer.name ?? null, supplierName: t.purchase?.supplier.name ?? null,
    totalQuantity, transportPerUnit, lines,
    payments: t.payments.map((p) => ({ id: p.id, amount: p.amount, currency: p.currency, date: fmtDateInput(p.date), method: p.method, referenceNumber: p.referenceNumber, notes: p.notes, createdByName: p.createdBy?.name ?? "—", status: p.status, locked: p.locked, version: p.version, seq: p.seq, exchangeRate: p.exchangeRate, branchId: p.branchId, branchName: p.branch?.name ?? null, affectsBranchBalance: p.affectsBranchBalance, ...payeeOf(p) })),
    createdByName: t.createdBy?.name ?? "—",
  };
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

// The Transport Report's FINAL figure — the "Outstanding" at the foot of Suppliers → Transport → Reports → All Transport, per currency
// and signed as that report shows it (positive = still owed to transporters, negative = overpaid / driver credit). The report's own
// foldTransportTotals over every approved-source obligation, the company-wide opening balance and every approved Other driver payment.
export async function getTransportReportOutstanding(): Promise<{ CDF: number; USD: number; count: number }> {
  const [rows, openingBalances, otherPayments] = await Promise.all([getTransportPayableRows(), getTransportOpeningBalances(), getDriverOtherPayments()]);
  const totals = foldTransportTotals(rows, openingBalances, foldDriverOtherPayments(otherPayments));
  return { CDF: totals.find((t) => t.currency === "CDF")?.outstanding ?? 0, USD: totals.find((t) => t.currency === "USD")?.outstanding ?? 0, count: rows.filter((r) => r.status !== "paid").length };
}

// The same final Outstanding valued in USD (2026-11-04, central rate resolution — lib/rateResolution.ts). USD stays USD. Each CDF obligation's outstanding (its cost minus its
// approved payments, both in CDF — payments are never revalued) is valued at
//   1. (a Transport row stores no rate of its own) the rate saved on its SOURCE: the original Declarer Dispatch (DeclarerDispatch.exchangeRate) or purchase
//      (SupplierPurchase.exchangeRate) — never another dispatch's, never today's rate when the source has one; else
//   2. the ACTIVE Finance rate — a FALLBACK, identified in `fallback`: a source without a saved rate, a source that no longer exists (unlinked), the company Transport
//      Opening Balance and approved Other driver payments (neither belongs to an obligation, so neither has a source rate); else
//   3. nothing — unconverted, excluded, listed in `missing` (only when no Finance rate is set).
// outstanding.CDF = convertedCdf + unconvertedCdf always. Same sign as the Transport Report (positive = still owed). Read-only.
export type TransportHistoricalBreakdown = {
  outstanding: { CDF: number; USD: number };
  usdEquivalent: number; convertedCdf: number; unconvertedCdf: number;
  missing: { kind: "obligation" | "opening" | "other"; ref: string; cdf: number; reason: string }[];
  fallback: { kind: "obligation" | "opening" | "other"; ref: string; cdf: number; usd: number; why: string }[];
  financeRate: number | null; rateUsage: RateUsage;
};
export function transportSourceRate(r: Pick<TransportPayableRow, "sourceExchangeRate">, financeRate: number | null): ResolvedRate {
  return resolveRate({ source: r.sourceExchangeRate, fallback: financeRate });
}
// Approved CDF "Other" driver payments in a USD valuation: each at the rate saved on it (2026-12-08); the ones saved without a rate stay together on the Finance fallback, as before.
export function valueOtherPayments(
  value: (kind: "other", ref: string, cdf: number, resolved: ResolvedRate, why: string) => void,
  payments: DriverOtherPaymentRow[], otherCdf: number, financeRate: number | null,
): void {
  let rated = 0;
  for (const p of payments) {
    if (p.status !== "approved" || p.currency !== "CDF" || !validRate(p.exchangeRate)) continue;
    rated += p.amount;
    value("other", driverPaymentNumber(p.seq), -p.amount, resolveRate({ own: p.exchangeRate }), "");
  }
  if (otherCdf - rated !== 0) value("other", "Approved Other driver payments", -(otherCdf - rated), resolveRate({ fallback: financeRate }), "an Other payment saved without a rate belongs to no obligation");
}

export async function getTransportOutstandingHistorical(): Promise<TransportHistoricalBreakdown> {
  const [rows, openingBalances, otherPayments, financeRate] = await Promise.all([getTransportPayableRows(), getTransportOpeningBalances(), getDriverOtherPayments(), getActiveFinanceRate()]);
  const other = foldDriverOtherPayments(otherPayments);
  const totals = foldTransportTotals(rows, openingBalances, other);
  const outstanding = { CDF: totals.find((t) => t.currency === "CDF")?.outstanding ?? 0, USD: totals.find((t) => t.currency === "USD")?.outstanding ?? 0 };
  let converted = 0, convertedCdf = 0;
  const missing: TransportHistoricalBreakdown["missing"] = [], fallback: TransportHistoricalBreakdown["fallback"] = [], rateUsage = emptyRateUsage();
  const value = (kind: "obligation" | "opening" | "other", ref: string, cdf: number, resolved: ResolvedRate, why: string) => {
    tallyRate(rateUsage, resolved.source, cdf);
    if (!resolved.rate) { missing.push({ kind, ref, cdf, reason: `${why} and no Finance exchange rate is set` }); return; }
    const usd = cdf / resolved.rate; converted += usd; convertedCdf += cdf;
    if (resolved.source === "finance-fallback") fallback.push({ kind, ref, cdf, usd, why });
  };
  for (const r of rows) {
    if (r.currency !== "CDF" || r.outstanding === 0) continue;
    const why = r.sourceType === "unlinked" ? "its source was deleted, so no source rate survives" : r.sourceType === "dispatch" ? "the source Declarer Dispatch has no saved rate" : "the source purchase has no saved rate";
    value("obligation", transportNumber(r.seq), r.outstanding, transportSourceRate(r, financeRate), why);
  }
  const openingCdf = openingBalances.find((o) => o.currency === "CDF")?.amount ?? 0;
  if (openingCdf !== 0) value("opening", "Company Transport Opening Balance", openingCdf, resolveRate({ fallback: financeRate }), "an opening balance stores no rate");
  const otherCdf = other.filter((o) => o.currency === "CDF").reduce((a, o) => a + o.applied + o.excess, 0);
  valueOtherPayments(value, otherPayments, otherCdf, financeRate);
  return { outstanding, usdEquivalent: outstanding.USD + converted, convertedCdf, unconvertedCdf: outstanding.CDF - convertedCdf, missing, fallback, financeRate, rateUsage };
}

export async function getTransportBalance(): Promise<TransportBalance> {
  const o = await getTransportReportOutstanding();
  return { cdf: -o.CDF + 0, usd: -o.USD + 0, count: o.count };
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
  exchangeRate?: number | null; // payment lines only: the rate saved on the payment
};
export type TransporterStatement = {
  transporterName: string; currency: "CDF" | "USD"; lines: TransporterStatementLine[];
  totalCost: number; totalPaid: number; closingBalance: number;
};

export function buildTransporterStatement(transporterName: string, rows: TransportPayableRow[]): TransporterStatement[] {
  const wanted = transporterName.trim().toLowerCase();
  const isWanted = (name: string) => name.trim().toLowerCase() === wanted;
  // A reassigned payment is on its new driver's statement, not on the obligation's.
  const paidHere = (r: TransportPayableRow) => r.payments.filter((p) => isApprovedTransportPayment(p) && isWanted(p.payeeDriverName ?? r.transporterName));
  const own = rows.filter((r) => isWanted(r.transporterName) || paidHere(r).length > 0);
  const byCurrency = new Map<string, TransportPayableRow[]>();
  for (const r of own) byCurrency.set(r.currency, [...(byCurrency.get(r.currency) ?? []), r]);
  return [...byCurrency.entries()].map(([currency, currencyRows]) => {
    type RawLine = Omit<TransporterStatementLine, "balance">;
    const raw: RawLine[] = [];
    for (const r of currencyRows) {
      if (isWanted(r.transporterName)) raw.push({ date: r.date, description: "Transport Cost", obligationNumber: transportNumber(r.seq), reference: r.reference, debit: r.amount, credit: 0, transportId: r.id });
      for (const p of paidHere(r)) raw.push({ date: p.date, description: "Transport Payment", obligationNumber: transportNumber(r.seq), reference: p.referenceNumber, debit: 0, credit: p.amount, exchangeRate: p.exchangeRate ?? null, transportId: r.id });
    }
    raw.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
    let running = 0;
    const lines: TransporterStatementLine[] = raw.map((l) => {
      running += l.debit - l.credit;
      return { ...l, balance: running };
    });
    const totalCost = lines.reduce((a, l) => a + l.debit, 0), totalPaid = lines.reduce((a, l) => a + l.credit, 0);
    return { transporterName, currency: currency as "CDF" | "USD", lines, totalCost, totalPaid, closingBalance: totalCost - totalPaid };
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
