// READ-ONLY analysis (2026-11-05): would counting the per-driver opening balances (DriverOpeningBalance) change the Transport outstanding, and are they already represented elsewhere?
// Today the Transport Report / General Report use only the company-wide Transport Opening Balance; the Drivers List adds each driver's own opening. This module changes nothing and
// proposes nothing automatically — it classifies each opening as LIKELY ELIGIBLE (nothing else could already contain it) or NEEDS REVIEW (with the exact reasons) and prices the proposed
// adjusted total, so the accounting decision can be made on real figures. Only SELECTs.
import { prisma } from "./db";
import { fmtDateInput } from "./format";
import { getTransportOutstandingHistorical } from "./transport";
import { resolveRate, getActiveFinanceRate } from "./rateResolution";

export type DriverOpeningRow = {
  driverId: string; driverName: string; driverNo: string; amountCdf: number; amountUsd: number; effectiveDate: string; recordedAt: string; recordedBy: string; notes: string;
  obligationsBefore: { count: number; cdf: number; usd: number };   // the driver's approved-dispatch obligations dated BEFORE the opening's effective date
  otherPaymentsBefore: { count: number; cdf: number; usd: number }; // the driver's approved Other payments dated before it
  status: "likely-eligible" | "needs-review"; reasons: string[];
};
export type DriverOpeningAnalysis = {
  financeRate: number | null; rows: DriverOpeningRow[];
  totals: { cdf: number; usd: number; eligibleCdf: number; eligibleUsd: number; reviewCdf: number; reviewUsd: number };
  companyOpening: { cdf: number; usd: number };
  unattributed: { cdf: number; usd: number };   // outstanding of obligation rows with NO driver (purchase-sourced, unlinked)
  current: { outstanding: { CDF: number; USD: number }; usdEquivalent: number; unconvertedCdf: number };
  proposed: { outstanding: { CDF: number; USD: number }; usdEquivalent: number; eligibleUsdEquivalent: number; upperBoundUsdEquivalent: number; unconvertedCdf: number };
};

export async function analyzeDriverOpeningBalances(): Promise<DriverOpeningAnalysis> {
  const [openings, copen, financeRate, current] = await Promise.all([
    prisma.driverOpeningBalance.findMany({ include: { driver: { select: { name: true, driverNo: true } }, createdBy: { select: { name: true } } }, orderBy: { createdAt: "asc" } }),
    prisma.transportOpeningBalance.findMany(), getActiveFinanceRate(), getTransportOutstandingHistorical(),
  ]);
  const companyOpening = { cdf: copen.filter((o) => o.currency === "CDF").reduce((a, o) => a + o.amount, 0), usd: copen.filter((o) => o.currency === "USD").reduce((a, o) => a + o.amount, 0) };
  const rows: DriverOpeningRow[] = [];
  for (const o of openings) {
    const obs = await prisma.transport.findMany({ where: { dispatch: { driverId: o.driverId, status: "approved" }, date: { lt: o.effectiveDate } }, select: { amount: true, currency: true } });
    const oth = await prisma.driverPayment.findMany({ where: { driverId: o.driverId, status: "approved", date: { lt: o.effectiveDate } }, select: { amount: true, currency: true } });
    const sum = (rs: { amount: number; currency: string }[], cur: string) => rs.filter((r) => r.currency === cur).reduce((a, r) => a + r.amount, 0);
    const obligationsBefore = { count: obs.length, cdf: sum(obs, "CDF"), usd: sum(obs, "USD") }, otherPaymentsBefore = { count: oth.length, cdf: sum(oth, "CDF"), usd: sum(oth, "USD") };
    const reasons: string[] = [];
    if (o.amountCdf === 0 && o.amountUsd === 0) reasons.push("the opening is zero — nothing to include");
    if (obligationsBefore.count > 0) reasons.push(`${obligationsBefore.count} obligation(s) of this driver are dated before the opening's effective date (CDF ${obligationsBefore.cdf} · USD ${obligationsBefore.usd}) — the opening may already include them`);
    if (otherPaymentsBefore.count > 0) reasons.push(`${otherPaymentsBefore.count} Other payment(s) to this driver predate it — the opening may already be net of them`);
    if (o.amountCdf !== 0 && companyOpening.cdf !== 0) reasons.push(`a company-wide Transport Opening Balance exists in CDF (${companyOpening.cdf}) — this driver's CDF opening may already be part of it`);
    if (o.amountUsd !== 0 && companyOpening.usd !== 0) reasons.push(`a company-wide Transport Opening Balance exists in USD (${companyOpening.usd}) — this driver's USD opening may already be part of it`);
    rows.push({ driverId: o.driverId, driverName: o.driver.name, driverNo: o.driver.driverNo, amountCdf: o.amountCdf, amountUsd: o.amountUsd, effectiveDate: fmtDateInput(o.effectiveDate), recordedAt: o.createdAt.toISOString(), recordedBy: o.createdBy?.name ?? "—", notes: o.notes, obligationsBefore, otherPaymentsBefore, status: reasons.length === 0 ? "likely-eligible" : "needs-review", reasons });
  }
  const totals = { cdf: 0, usd: 0, eligibleCdf: 0, eligibleUsd: 0, reviewCdf: 0, reviewUsd: 0 };
  for (const r of rows) { totals.cdf += r.amountCdf; totals.usd += r.amountUsd; if (r.status === "likely-eligible") { totals.eligibleCdf += r.amountCdf; totals.eligibleUsd += r.amountUsd; } else { totals.reviewCdf += r.amountCdf; totals.reviewUsd += r.amountUsd; } }
  const noDriver = await prisma.transport.findMany({ where: { OR: [{ dispatchId: null }, { dispatch: { status: "approved", driverId: null } }] }, include: { payments: { where: { status: "approved" } } } });
  const unattributed = { cdf: 0, usd: 0 };
  for (const t of noDriver) { const out = t.amount - t.payments.reduce((a, p) => a + p.amount, 0); if (t.currency === "USD") unattributed.usd += out; else unattributed.cdf += out; }
  // A driver's CDF opening has no source record, so it is valued like any other record without a rate: the Finance rate as a fallback, else left unconverted.
  const fx = resolveRate({ fallback: financeRate });
  const toUsd = (cdf: number) => (fx.rate ? cdf / fx.rate : 0), unconvOf = (cdf: number) => (fx.rate ? 0 : cdf);
  const proposedOutstanding = { CDF: current.outstanding.CDF + totals.eligibleCdf, USD: current.outstanding.USD + totals.eligibleUsd };
  return {
    financeRate, rows, totals, companyOpening, unattributed,
    current: { outstanding: current.outstanding, usdEquivalent: current.usdEquivalent, unconvertedCdf: current.unconvertedCdf },
    proposed: {
      outstanding: proposedOutstanding, eligibleUsdEquivalent: totals.eligibleUsd + toUsd(totals.eligibleCdf),
      usdEquivalent: current.usdEquivalent + totals.eligibleUsd + toUsd(totals.eligibleCdf), upperBoundUsdEquivalent: current.usdEquivalent + totals.usd + toUsd(totals.cdf),
      unconvertedCdf: current.unconvertedCdf + unconvOf(totals.eligibleCdf),
    },
  };
}
