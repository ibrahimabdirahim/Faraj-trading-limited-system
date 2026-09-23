// Shared by the Daily Reports page's own initial `take: 300` query (app/(app)/reports-daily/
// page.tsx), getDailyReportsPage (Load More), and getDailyReportsExportData (export) in
// app/actions.ts — one include shape and one row-mapping function so a report can never be
// mapped to a row differently across the three. Lives outside app/actions.ts (a "use server"
// file, where every export must itself be an async Server Action) purely so this plain
// object/function pair can be exported and shared.
import type { Prisma } from "@prisma/client";
import { fmtDateInput } from "./format";

export const DAILY_REPORT_INCLUDE = {
  branch: true, expenses: true, createdBy: true, approvedBy: { select: { name: true } },
  receipts: { include: { product: true } }, receiptLines: true, branchPayments: { select: { id: true } },
} as const;

export type DailyReportWithRelations = Prisma.DailyReportGetPayload<{ include: typeof DAILY_REPORT_INCLUDE }>;

export function mapDailyReportRow(r: DailyReportWithRelations) {
  let expCdf = 0, expUsd = 0;
  for (const e of r.expenses) { if (e.currency === "USD") expUsd += e.amount; else expCdf += e.amount; }
  return {
    id: r.id, version: r.version, date: fmtDateInput(r.date), branchId: r.branchId,
    branchName: r.branch.name, branchManager: r.branch.manager,
    cashCdf: r.cashCdf, cashUsd: r.cashUsd, expCdf, expUsd,
    source: r.source, linkedPaymentCount: r.branchPayments.length,
    status: (r.status === "approved" ? "approved" : "pending") as "approved" | "pending",
    locked: r.locked, createdByName: r.createdBy?.name ?? "—", note: r.note,
    // Read-only, for the approval side of the Daily Reports page — the existing approvedBy
    // relation, never a second approval record.
    approvedByName: r.approvedBy?.name ?? null,
    expenses: r.expenses.map((e) => ({ id: e.id, category: e.category, description: e.description, amount: e.amount, currency: e.currency })),
    // Older reports (before manual entry was split out of the inventory ledger) may still carry
    // real StockReceipt rows — shown alongside the free-text DailyReportReceiptLine rows every
    // report uses going forward, so history never disappears from this view.
    receipts: [
      ...r.receipts.map((rc) => ({ id: rc.id, productName: rc.product.name, unit: rc.product.unit, quantity: rc.quantity, supplier: rc.supplier, note: rc.note })),
      ...r.receiptLines.map((rl) => ({ id: rl.id, productName: rl.productName, unit: "", quantity: rl.quantity, supplier: rl.supplier, note: "" })),
    ],
  };
}
