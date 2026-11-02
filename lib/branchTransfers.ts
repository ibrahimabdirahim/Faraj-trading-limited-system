// Branch-to-Branch Payment (2026-09-23) — THE one read-side loader behind the Branch Payments
// page's "Branch to Branch Payment" tab, its "Load more", totals, export, detail view and printed
// document. ONE BranchToBranchPayment row = ONE list row; the two branch effects ("From Balance
// After" / "To Balance After") are DERIVED here from that single row through
// getBranchBalanceSnapshotter (lib/metrics.ts — the same rows and fold every other Branch Accounts
// screen uses) + computeBranchToBranchEffect — never stored, never a second formula, never two
// transactions. This file itself reads no ledger table; balances only ever come from lib/metrics.ts.
import type { Prisma } from "@prisma/client";
import { prisma } from "./db";
import { fmtDateInput, branchToBranchNumber } from "./format";
import { type BranchAccess } from "./branchAccess";
import { branchToBranchWhere, type BranchToBranchExportFilters } from "./listFilters";
import { getBranchBalanceSnapshotter } from "./metrics";
import { computeBranchToBranchEffect } from "./currencySettlementMath";

export type BranchTransferRow = {
  id: string; version: number; seq: number; number: string;
  fromBranchId: string; fromBranchName: string; toBranchId: string; toBranchName: string;
  date: string; amountCdf: number; amountUsd: number; exchangeRate: number;
  method: string; referenceNumber: string; notes: string;
  charges: number; chargesCurrency: string; // optional bank / transaction charges (needed to re-open a pending transfer for editing)
  status: string; locked: boolean; createdByName: string; approvedByName: string | null;
  // The balance each branch is left with once THIS transfer is applied on top of everything else
  // approved on-or-before its date (this row's own effect excluded from the "before"), so a
  // pending row previews exactly what approving it will do and an approved row shows what it did.
  fromBeforeCdf: number; fromBeforeUsd: number; fromAfterCdf: number; fromAfterUsd: number;
  toBeforeCdf: number; toBeforeUsd: number; toAfterCdf: number; toAfterUsd: number;
};

const TRANSFER_INCLUDE = { fromBranch: { select: { name: true } }, toBranch: { select: { name: true } }, createdBy: { select: { name: true } }, approvedBy: { select: { name: true } } } as const;
type TransferWithRelations = Prisma.BranchToBranchPaymentGetPayload<{ include: typeof TRANSFER_INCLUDE }>;

type Snapshotter = NonNullable<Awaited<ReturnType<typeof getBranchBalanceSnapshotter>>>;

function toRow(t: TransferWithRelations, ledgers: Snapshotter): BranchTransferRow {
  const fromBefore = ledgers.balanceAsOf(t.fromBranchId, t.date, t.id);
  const toBefore = ledgers.balanceAsOf(t.toBranchId, t.date, t.id);
  const effect = computeBranchToBranchEffect({ cdf: fromBefore.balanceCdf, usd: fromBefore.balanceUsd }, { cdf: toBefore.balanceCdf, usd: toBefore.balanceUsd }, t.amountCdf, t.amountUsd, t.exchangeRate);
  return {
    id: t.id, version: t.version, seq: t.seq, number: branchToBranchNumber(t.seq),
    fromBranchId: t.fromBranchId, fromBranchName: t.fromBranch.name, toBranchId: t.toBranchId, toBranchName: t.toBranch.name,
    date: fmtDateInput(t.date), amountCdf: t.amountCdf, amountUsd: t.amountUsd, exchangeRate: t.exchangeRate,
    method: t.method, referenceNumber: t.referenceNumber, notes: t.notes, charges: t.charges, chargesCurrency: t.chargesCurrency,
    status: t.status, locked: t.locked, createdByName: t.createdBy?.name ?? "—", approvedByName: t.approvedBy?.name ?? null,
    fromBeforeCdf: fromBefore.balanceCdf, fromBeforeUsd: fromBefore.balanceUsd, fromAfterCdf: effect.fromAfterCdf, fromAfterUsd: effect.fromAfterUsd,
    toBeforeCdf: toBefore.balanceCdf, toBeforeUsd: toBefore.balanceUsd, toAfterCdf: effect.toAfterCdf, toAfterUsd: effect.toAfterUsd,
  };
}

export async function fetchBranchTransfers(filters: BranchToBranchExportFilters, access: BranchAccess, page: { skip?: number; take: number }): Promise<BranchTransferRow[]> {
  const rows = await prisma.branchToBranchPayment.findMany({
    where: branchToBranchWhere(filters, access), orderBy: [{ date: "desc" }, { id: "desc" }], include: TRANSFER_INCLUDE, skip: page.skip, take: page.take,
  });
  if (rows.length === 0) return [];
  const ledgers = (await getBranchBalanceSnapshotter(rows.flatMap((r) => [r.fromBranchId, r.toBranchId])))!;
  return rows.map((t) => toRow(t, ledgers));
}

export async function getBranchTransferById(id: string, access: BranchAccess): Promise<BranchTransferRow | null> {
  const t = await prisma.branchToBranchPayment.findFirst({ where: { id, ...branchToBranchWhere({}, access) }, include: TRANSFER_INCLUDE });
  if (!t) return null;
  const ledgers = (await getBranchBalanceSnapshotter([t.fromBranchId, t.toBranchId]))!;
  return toRow(t, ledgers);
}
