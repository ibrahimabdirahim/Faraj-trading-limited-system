import { aggregateDriverOutstanding, type DriverOutstandingTotals } from "./driverOutstanding";
import { prisma } from "./db";
import { fmtDateInput } from "./format";
import { getActiveFinanceRate, resolveRate, emptyRateUsage, tallyRate } from "./rateResolution";
import { getTransportOpeningBalances, valueOtherPayments, transportSourceRate, transportNumber, type TransportHistoricalBreakdown, getTransportPayableRows, foldTransportByDriver, applyDriverOpeningBalance, flattenTransportPaymentHistory, type DriverBalanceTotals, type DriverOpeningBalanceRow, type TransportPayableRow, type TransportPaymentHistoryRow, getDriverOtherPayments, foldDriverOtherPayments, type DriverOtherPaymentRow } from "./transport";

export type { DriverOpeningBalanceRow } from "./transport";

// One row per driver (DriverOpeningBalance is @unique on driverId), read in bulk here (never one
// query per driver) and merged into Outstanding by applyDriverOpeningBalance (lib/transport.ts).
// A driver with no row at all reads as null everywhere (never fabricated 0/0 vs "unset").
async function getDriverOpeningBalances(): Promise<Map<string, DriverOpeningBalanceRow>> {
  const rows = await prisma.driverOpeningBalance.findMany();
  return new Map(rows.map((r) => [r.driverId, { amountCdf: r.amountCdf, amountUsd: r.amountUsd, effectiveDate: fmtDateInput(r.effectiveDate), notes: r.notes }]));
}

// Driver — the person physically transporting goods on a Declarer Dispatch (2026-09-14 "add
// driver to declarer dispatch"). The Driver row itself is still pure shipment metadata: no
// balance, no payments, no accounting fields of its own (see Driver's own schema comment).
// Since 2026-09-25 ("unified driver / dispatch / transport workflow") a driver's transport figures
// are DERIVED here from the existing records through the existing relationships —
// Driver → DeclarerDispatch.driverId → Transport.dispatchId → TransportPayment — using the SAME
// canonical getTransportPayableRows/foldTransportByDriver every Transport screen reads. Nothing is
// stored on Driver, no DriverBalance table exists, and currencies are never combined.

export type DriverRow = {
  id: string; name: string; driverNo: string; status: string; notes: string; createdAt: Date; dispatchCount: number;
  // The driver's OWN record (2026-09-26): always populated regardless of `withTransport` — it is
  // Driver data (edited in the Driver Edit form, gated on inventory:edit), not Transport money.
  openingBalance: DriverOpeningBalanceRow | null;
  // One entry per currency the driver has transport in, Outstanding already including the opening
  // balance above (applyDriverOpeningBalance) — empty when `withTransport` is false, or when the
  // driver has neither transport nor an opening balance.
  transport: DriverBalanceTotals[];
};

// `withTransport` (permission audit, 2026-09-25): transport money is "suppliers:view" data (the
// Transport page's own gate), while the driver list itself is "inventory:view". Callers pass true
// ONLY when the viewer holds suppliers:view; the default returns empty `transport` arrays and never
// even reads the Transport rows, so an inventory-only user (page or getDriversAction) is never sent
// a figure they can't see on the Transport page.
export async function getDrivers(opts: { withTransport?: boolean } = {}): Promise<DriverRow[]> {
  // Three queries for the whole list regardless of driver count — drivers with their dispatch
  // count, the driver-owned opening balances, plus (only when requested) the ONE canonical
  // transport read — never one query per driver.
  const [rows, openings, transportRows, otherPayments] = await Promise.all([
    prisma.driver.findMany({ orderBy: { name: "asc" }, include: { _count: { select: { dispatches: true } } } }),
    getDriverOpeningBalances(),
    opts.withTransport ? getTransportPayableRows() : Promise.resolve([] as TransportPayableRow[]),
    opts.withTransport ? getDriverOtherPayments() : Promise.resolve([] as DriverOtherPaymentRow[]),
  ]);
  const totals = foldTransportByDriver(transportRows);
  const otherAmounts = foldDriverOtherPayments(otherPayments); // approved "Other" payments only (2026-10-29)
  return rows.map((d) => {
    const opening = openings.get(d.id) ?? null;
    return {
      id: d.id, name: d.name, driverNo: d.driverNo, status: d.status, notes: d.notes, createdAt: d.createdAt, dispatchCount: d._count.dispatches,
      openingBalance: opening,
      transport: opts.withTransport ? applyDriverOpeningBalance(totals.filter((t) => t.driverId === d.id), opening, d, otherAmounts) : [],
    };
  });
}

// status/notes included (2026-09-14 "open driver details from driver selection") so the Declarer
// Dispatch form's own read-only "Driver Details" card and its "View full details" action never
// need a second round trip — Driver has no fields beyond these (see the model's own schema
// comment), so this already IS the complete record.
export type DriverOption = { id: string; name: string; driverNo: string; status: string; notes: string };

// The Declarer Dispatch form's own driver picker — Active drivers only, same "inactive parties
// disappear from active-selection lists" convention as getSupplierBalanceOnly/activeSuppliers
// filtering elsewhere in this app.
export async function getActiveDrivers(): Promise<DriverOption[]> {
  const rows = await prisma.driver.findMany({ where: { status: "Active" }, orderBy: { name: "asc" }, select: { id: true, name: true, driverNo: true, status: true, notes: true } });
  return rows;
}

// THE canonical Driver Profile (2026-09-25) — the one read behind /inventory/drivers/[id],
// reached from Managed Drivers AND from a Transporter name on the Transport page. Everything
// financial on it is the driver's own slice of the SAME getTransportPayableRows the Transport
// page renders (filtered by the resolved driverId), folded by foldTransportByDriver and
// flattened by flattenTransportPaymentHistory — never a second query or formula, so the profile
// can never disagree with the Transport page. Dispatches come straight from the existing
// DeclarerDispatch.driverId relationship.
export type DriverDispatchRow = {
  id: string; seq: number; date: string; arrivalDate: string | null; declarerName: string; reference: string; status: string; locked: boolean;
  totalQuantity: number; lineCount: number;
};
export type DriverProfile = {
  driver: { id: string; name: string; driverNo: string; status: string; notes: string; createdAt: Date };
  dispatchCount: number;
  transportJobs: number;
  // The driver's own opening balance (2026-09-26): always populated regardless of `withTransport`
  // — Driver data, visible to anyone who can open this profile (inventory:view).
  openingBalance: DriverOpeningBalanceRow | null;
  // Outstanding already includes `openingBalance` above (applyDriverOpeningBalance) — [] when
  // `withTransport` is false.
  totals: DriverBalanceTotals[];
  dispatches: DriverDispatchRow[];
  transports: TransportPayableRow[];
  payments: TransportPaymentHistoryRow[];
  // "Other" payments to this driver (DriverPayment, 2026-10-29) — pending and approved, newest first; [] without `withTransport`.
  otherPayments: DriverOtherPaymentRow[];
};

// Same `withTransport` rule as getDrivers: without it the profile carries the driver and their
// dispatches only — no transport rows, payments or totals are read or returned.
export async function getDriverProfile(driverId: string, opts: { withTransport?: boolean } = {}): Promise<DriverProfile | null> {
  const [driver, openingRow, transportRows, allOther] = await Promise.all([
    prisma.driver.findUnique({
      where: { id: driverId },
      include: {
        dispatches: { orderBy: [{ date: "desc" }, { seq: "desc" }], include: { declarer: { select: { name: true } }, lines: { select: { quantity: true } } } },
      },
    }),
    prisma.driverOpeningBalance.findUnique({ where: { driverId } }),
    opts.withTransport ? getTransportPayableRows() : Promise.resolve([] as TransportPayableRow[]),
    opts.withTransport ? getDriverOtherPayments() : Promise.resolve([] as DriverOtherPaymentRow[]),
  ]);
  if (!driver) return null;
  const otherPayments = allOther.filter((p) => p.driverId === driverId);
  const openingBalance: DriverOpeningBalanceRow | null = openingRow ? { amountCdf: openingRow.amountCdf, amountUsd: openingRow.amountUsd, effectiveDate: fmtDateInput(openingRow.effectiveDate), notes: openingRow.notes } : null;
  const transports = transportRows.filter((r) => r.driverId === driver.id);
  return {
    driver: { id: driver.id, name: driver.name, driverNo: driver.driverNo, status: driver.status, notes: driver.notes, createdAt: driver.createdAt },
    dispatchCount: driver.dispatches.length,
    transportJobs: transports.length,
    openingBalance,
    // Folded over ALL rows, then narrowed: a payment reassigned to this driver sits on another driver's obligation.
    totals: opts.withTransport ? applyDriverOpeningBalance(foldTransportByDriver(transportRows).filter((t) => t.driverId === driver.id), openingBalance, driver, foldDriverOtherPayments(otherPayments)) : [],
    dispatches: driver.dispatches.map((d) => ({
      id: d.id, seq: d.seq, date: fmtDateInput(d.date), arrivalDate: d.arrivalDate ? fmtDateInput(d.arrivalDate) : null,
      declarerName: d.declarer.name, reference: d.reference, status: d.status, locked: d.locked,
      totalQuantity: d.lines.reduce((a, l) => a + l.quantity, 0), lineCount: d.lines.length,
    })),
    transports,
    payments: flattenTransportPaymentHistory(transportRows).filter((p) => (p.payeeDriverId ?? transportRows.find((r) => r.id === p.transportId)?.driverId) === driver.id),
    otherPayments,
  };
}

// ---- The Faraj General Report's Transport figure (2026-11-05 owner rule): the SUM of every driver's final outstanding balance, exactly as the Drivers List shows it ----
// Built directly on getDrivers({ withTransport: true }) — the Drivers List's own function — so the two can never disagree: per driver, approved obligations − approved
// payments − approved Other payments + that driver's own opening balance (positive = owed to the driver, negative = driver credit, never capped). What the Drivers List does NOT
// contain is reported SEPARATELY in `separate`, never added silently: approved obligations with no driver (purchase-sourced / unlinked / driverless dispatch) and the company-wide
// Transport Opening Balance. Valuation (central rule, lib/rateResolution.ts): USD as is; each driver's CDF obligation at its source dispatch's saved rate; a driver opening balance and an
// approved Other payment (neither belongs to an obligation) at the active Finance rate as a named FALLBACK; no rate at all -> unconverted, listed, never guessed. Read-only.
export type DriversOutstandingHistorical = TransportHistoricalBreakdown & {
  driverCount: number; driversWithBalance: number;
  separate: { unassigned: { CDF: number; USD: number; refs: string[] }; companyOpening: { CDF: number; USD: number } };
  // Gross obligations / gross approved payments / Other payments / signed net / credits, per currency (lib/driverOutstanding.ts) — additive; `outstanding` above is `net`.
  driverTotals: DriverOutstandingTotals;
};
export async function getDriversOutstandingHistorical(): Promise<DriversOutstandingHistorical> {
  const [drivers, rows, openings, financeRate, otherPayments] = await Promise.all([getDrivers({ withTransport: true }), getTransportPayableRows(), getTransportOpeningBalances(), getActiveFinanceRate(), getDriverOtherPayments()]);
  // The authoritative aggregation (lib/driverOutstanding.ts): Σ of the drivers' SIGNED balances — the one sum every location uses. Gross obligations / gross payments / net are kept apart.
  const driverTotals = aggregateDriverOutstanding(drivers.flatMap((d) => d.transport));
  const outstanding = { CDF: driverTotals.CDF.net, USD: driverTotals.USD.net };
  const openCdf = driverTotals.CDF.openings, otherCdf = driverTotals.CDF.otherPayments;
  const withBalance = drivers.filter((d) => d.transport.some((t) => t.outstanding !== 0)).length;
  let converted = 0, convertedCdf = 0;
  const missing: TransportHistoricalBreakdown["missing"] = [], fallback: TransportHistoricalBreakdown["fallback"] = [], rateUsage = emptyRateUsage();
  const value = (kind: "obligation" | "opening" | "other", ref: string, cdf: number, resolved: ReturnType<typeof resolveRate>, why: string) => {
    tallyRate(rateUsage, resolved.source, cdf);
    if (!resolved.rate) { missing.push({ kind, ref, cdf, reason: `${why} and no Finance exchange rate is set` }); return; }
    const usd = cdf / resolved.rate; converted += usd; convertedCdf += cdf;
    if (resolved.source === "finance-fallback") fallback.push({ kind, ref, cdf, usd, why });
  };
  for (const r of rows) {
    if (!r.driverId || r.currency !== "CDF" || r.outstanding === 0) continue;
    value("obligation", transportNumber(r.seq), r.outstanding, transportSourceRate(r, financeRate), r.sourceType === "dispatch" ? "the source Declarer Dispatch has no saved rate" : "its source has no saved rate");
  }
  if (openCdf !== 0) value("opening", "Driver opening balances", openCdf, resolveRate({ fallback: financeRate }), "a driver opening balance stores no rate");
  valueOtherPayments(value, otherPayments, otherCdf, financeRate);
  const un = rows.filter((r) => !r.driverId && r.outstanding !== 0);
  const unassigned = { CDF: un.filter((r) => r.currency === "CDF").reduce((a, r) => a + r.outstanding, 0), USD: un.filter((r) => r.currency === "USD").reduce((a, r) => a + r.outstanding, 0), refs: un.map((r) => transportNumber(r.seq)) };
  const companyOpening = { CDF: openings.filter((o) => o.currency === "CDF").reduce((a, o) => a + o.amount, 0), USD: openings.filter((o) => o.currency === "USD").reduce((a, o) => a + o.amount, 0) };
  return {
    outstanding, usdEquivalent: outstanding.USD + converted, convertedCdf, unconvertedCdf: outstanding.CDF - convertedCdf, missing, fallback, financeRate, rateUsage,
    driverCount: drivers.length, driversWithBalance: withBalance, separate: { unassigned, companyOpening }, driverTotals,
  };
}

// SIGN CONVENTION (owner rule 2026-11-05). The Drivers List is in the DRIVER's account perspective: positive = Faraj still owes the driver, negative = overpaid / driver credit. The Faraj General Report is in the
// COMPANY's perspective, like Suppliers (assets positive, liabilities negative — which is also what makes its Variance a net position): General Report Transport = −(the sum of all drivers' signed balances), AFTER
// each CDF amount has been valued at its rate. Not an absolute value — a driver credit of −240,000 FC becomes a positive amount, a driver Faraj owes becomes negative, and mixed drivers net. `+ 0` avoids a "-0".
export const generalReportTransportUsd = (h: { usdEquivalent: number }): number => -h.usdEquivalent + 0;

// THE Transport Payable position (owner decision 2026-11-17): the Faraj General Report's Transport rule — the sum of every driver's final balance (getDriversOutstandingHistorical, which resolves every
// CDF amount through lib/rateResolution.ts: saved source rate → active Finance → Exchange Rate (named fallback) → unconverted) — and NOTHING ELSE. The Dashboard, the Financial Position panel, the
// Management summary and the General Report all call this one function, so they cannot show different Transport Payable figures. Company perspective (negative = Faraj owes), like Suppliers.
//   usd            — the General Report figure: the drivers' balance valued in USD.
//   nativeCdf/Usd  — the drivers' CDF-denominated and USD-denominated balances, company perspective (the native amounts stay visible).
//   unconvertedCdf — native CDF that could not be valued (no saved rate and no Finance rate), company perspective; excluded from `usd`, never shown as 0.
//   separate       — what the Drivers List does NOT contain (obligations with no driver, the company-wide opening balance): reported next to the figure, never added silently.
export type TransportPayablePosition = {
  usd: number; nativeCdf: number; nativeUsd: number; unconvertedCdf: number;
  fallbackCount: number; missingCount: number; driversWithBalance: number;
  separate: DriversOutstandingHistorical["separate"];
  historical: DriversOutstandingHistorical;
};
export async function getTransportPayablePosition(): Promise<TransportPayablePosition> {
  const h = await getDriversOutstandingHistorical();
  return {
    usd: generalReportTransportUsd(h), nativeCdf: -h.outstanding.CDF + 0, nativeUsd: -h.outstanding.USD + 0, unconvertedCdf: generalReportTransportUnconvertedCdf(h),
    fallbackCount: h.fallback.length, missingCount: h.missing.length, driversWithBalance: h.driversWithBalance, separate: h.separate, historical: h,
  };
}
export const generalReportTransportUnconvertedCdf = (h: { unconvertedCdf: number }): number => -h.unconvertedCdf + 0;
