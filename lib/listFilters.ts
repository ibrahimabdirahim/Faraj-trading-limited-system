import type { Prisma } from "@prisma/client";
import { branchWhere, type BranchAccess, branchOrBranchlessWhere } from "./branchAccess";
import { parseBusinessDate, endOfBusinessDate } from "./format";

// The list pages' filter definitions (search text, status, date range, branch) — one per list,
// used by BOTH that list's paginated "Load more" server action and its totals/export action in
// app/actions.ts, so a search can never resolve to one set of rows on screen and a different set
// in the totals or the exported file. Plain functions (no "use server", no session) so they can be
// exercised directly against the database in tests.
//
// Every builder that takes `access` spreads branchWhere(access) FIRST and unconditionally — a
// caller cannot obtain a where clause for a branch-owned table without its authorization scope.
// Text matching is a case-insensitive substring match; from/to are a closed business-date range.

export type BranchCashGivenExportFilters = { q?: string; from?: string; to?: string; branchId?: string };
export type BranchGoodsDispatchExportFilters = { q?: string; status?: string; from?: string; to?: string };
export type BranchGoodsSettlementExportFilters = { q?: string; status?: string; from?: string; to?: string };
export type CustomerPaymentsExportFilters = { q?: string; from?: string; to?: string; status?: string };
export type CustomerSalesExportFilters = { q?: string; from?: string; to?: string };
export type DailyReportsExportFilters = { q?: string; branchId?: string; status?: string; from?: string; to?: string };
export type DeclarerPaymentsExportFilters = { q?: string; from?: string; to?: string; status?: string };
export type GoodsReceivedExportFilters = { q?: string };
export type GoodsSettlementsExportFilters = { q?: string; status?: string; from?: string; to?: string };
// `kind` (2026-09-22) — SupplierPayment.kind, "payment" | "receive_cash". Pay Supplier and Receive
// Cash are two completely separate lists/exports built on the SAME model; every caller that reads
// SupplierPayment for either of those two screens passes its own fixed `kind` here so the two
// transaction types can never mix on screen, in "Load more", in a total, or in an exported file.
// Optional only so callers unrelated to that split (there are none left after 2026-09-22, kept for
// type-safety on a filters object built incrementally) aren't forced to supply it.
export type SupplierPaymentsExportFilters = { q?: string; from?: string; to?: string; status?: string; kind?: "payment" | "receive_cash" };
export type SupplierPurchasesExportFilters = { q?: string; from?: string; to?: string };

// ONE filter definition shared by getDailyReportsPage (the on-screen list) and getDailyReportsExportData
// (totals + export), so a search can never match a different set of rows in the list than in
// the totals/export. Authorization scope is part of it, never optional.
export function dailyReportsWhere(filters: DailyReportsExportFilters, access: BranchAccess): Prisma.DailyReportWhereInput {
  return {
    deletedAt: null,
    ...branchWhere(access),
    ...(filters.branchId && filters.branchId !== "all" ? { branchId: filters.branchId } : {}),
    ...(filters.status && filters.status !== "all" ? { status: filters.status } : {}),
    ...(filters.from || filters.to ? { date: { ...(filters.from ? { gte: parseBusinessDate(filters.from) } : {}), ...(filters.to ? { lte: endOfBusinessDate(filters.to) } : {}) } } : {}),
    ...(filters.q ? { OR: [{ branch: { name: { contains: filters.q, mode: "insensitive" } } }, { branch: { manager: { contains: filters.q, mode: "insensitive" } } }, { createdBy: { name: { contains: filters.q, mode: "insensitive" } } }] } : {}),
  };
}

// ONE filter definition shared by getBranchCashGivenPage (the on-screen list) and
// getBranchCashGivenExportData (totals + export). BranchCashGiven ("Give Cash" — Faraj handing
// cash TO a branch) is its own Prisma model, physically separate from BranchPayment (2026-09-21
// "Branch Payment — add Give Cash") — so unlike SupplierPayment's `kind` column, there is no
// discriminator to scope here: every row this builder can ever match already IS a Give Cash
// transaction, never a Branch Payment. 2026-09-22 "Branch Payment vs Give Cash — completely
// separate lists": brings Give Cash's own list up to the same filtering standard the rest of the
// app's lists already have (it previously had none at all — no search, no date range, no branch
// filter, no server-verified totals, no "Load more" past its capped initial 300).
export function branchCashGivenWhere(filters: BranchCashGivenExportFilters, access: BranchAccess): Prisma.BranchCashGivenWhereInput {
  return {
    ...branchWhere(access),
    ...(filters.branchId && filters.branchId !== "all" ? { branchId: filters.branchId } : {}),
    ...(filters.from || filters.to ? { date: { ...(filters.from ? { gte: parseBusinessDate(filters.from) } : {}), ...(filters.to ? { lte: endOfBusinessDate(filters.to) } : {}) } } : {}),
    ...(filters.q ? { OR: [{ branch: { name: { contains: filters.q, mode: "insensitive" } } }, { referenceNumber: { contains: filters.q, mode: "insensitive" } }, { method: { contains: filters.q, mode: "insensitive" } }] } : {}),
  };
}

// ONE filter definition shared by getGoodsSettlementsPage (the on-screen list) and getGoodsSettlementsExportData
// (totals + export), so a search can never match a different set of rows in the list than in
// the totals/export. Authorization scope is part of it, never optional.
export function goodsSettlementsWhere(filters: GoodsSettlementsExportFilters, access: BranchAccess): Prisma.SupplierGoodsSettlementWhereInput {
  return {
    // Branchless since 2026-09-27 (historical rows may still carry a branch) — see branchOrBranchlessWhere.
    ...branchOrBranchlessWhere(access),
    ...(filters.status && filters.status !== "all" ? { status: filters.status } : {}),
    ...(filters.from || filters.to ? { date: { ...(filters.from ? { gte: parseBusinessDate(filters.from) } : {}), ...(filters.to ? { lte: endOfBusinessDate(filters.to) } : {}) } } : {}),
    ...(filters.q ? { OR: [{ supplier: { name: { contains: filters.q, mode: "insensitive" } } }, { branch: { name: { contains: filters.q, mode: "insensitive" } } }, { notes: { contains: filters.q, mode: "insensitive" } }] } : {}),
  };
}

// ONE filter definition shared by getBranchGoodsDispatchesPage (the on-screen list) and getBranchGoodsDispatchesExportData
// (totals + export), so a search can never match a different set of rows in the list than in
// the totals/export. Authorization scope is part of it, never optional.
export function branchGoodsDispatchesWhere(filters: BranchGoodsDispatchExportFilters, access: BranchAccess): Prisma.BranchGoodsDispatchWhereInput {
  return {
    ...branchWhere(access),
    ...(filters.status ? { status: filters.status } : {}),
    ...(filters.from || filters.to ? { date: { ...(filters.from ? { gte: parseBusinessDate(filters.from) } : {}), ...(filters.to ? { lte: endOfBusinessDate(filters.to) } : {}) } } : {}),
    ...(filters.q ? { OR: [{ branch: { name: { contains: filters.q, mode: "insensitive" } } }, { notes: { contains: filters.q, mode: "insensitive" } }] } : {}),
  };
}

// ONE filter definition shared by getSupplierPurchasesPage (the on-screen list) and getSupplierPurchasesExportData
// (totals + export), so a search can never match a different set of rows in the list than in
// the totals/export. Authorization scope is part of it, never optional.
export function supplierPurchasesWhere(filters: SupplierPurchasesExportFilters): Prisma.SupplierPurchaseWhereInput {
  return {
    ...(filters.from || filters.to ? { date: { ...(filters.from ? { gte: parseBusinessDate(filters.from) } : {}), ...(filters.to ? { lte: endOfBusinessDate(filters.to) } : {}) } } : {}),
    ...(filters.q ? { OR: [{ supplier: { name: { contains: filters.q, mode: "insensitive" } } }, { invoiceNumber: { contains: filters.q, mode: "insensitive" } }] } : {}),
  };
}

// ONE filter definition shared by getSupplierPaymentsPage (the on-screen list) and getSupplierPaymentsExportData
// (totals + export), so a search can never match a different set of rows in the list than in
// the totals/export. Authorization scope is part of it, never optional.
export function supplierPaymentsWhere(filters: SupplierPaymentsExportFilters, access: BranchAccess): Prisma.SupplierPaymentWhereInput {
  return {
    ...branchWhere(access),
    // Scopes to exactly one SupplierPayment.kind when the caller is one of the two split
    // Pay Supplier / Receive Cash screens — see this type's own comment on `kind` above.
    ...(filters.kind ? { kind: filters.kind } : {}),
    ...(filters.status && filters.status !== "all" ? { status: filters.status } : {}),
    ...(filters.from || filters.to ? { date: { ...(filters.from ? { gte: parseBusinessDate(filters.from) } : {}), ...(filters.to ? { lte: endOfBusinessDate(filters.to) } : {}) } } : {}),
    ...(filters.q ? { OR: [{ supplier: { name: { contains: filters.q, mode: "insensitive" } } }, { referenceNumber: { contains: filters.q, mode: "insensitive" } }, { method: { contains: filters.q, mode: "insensitive" } }] } : {}),
  };
}

// ONE filter definition shared by getDeclarerPaymentsPage (the on-screen list) and getDeclarerPaymentsExportData
// (totals + export), so a search can never match a different set of rows in the list than in
// the totals/export. Authorization scope is part of it, never optional.
export function declarerPaymentsWhere(filters: DeclarerPaymentsExportFilters): Prisma.DeclarerPaymentWhereInput {
  return {
    ...(filters.status && filters.status !== "all" ? { status: filters.status } : {}),
    ...(filters.from || filters.to ? { date: { ...(filters.from ? { gte: parseBusinessDate(filters.from) } : {}), ...(filters.to ? { lte: endOfBusinessDate(filters.to) } : {}) } } : {}),
    ...(filters.q ? { OR: [{ declarer: { name: { contains: filters.q, mode: "insensitive" } } }, { referenceNumber: { contains: filters.q, mode: "insensitive" } }, { method: { contains: filters.q, mode: "insensitive" } }, { purchase: { supplier: { name: { contains: filters.q, mode: "insensitive" } } } }, { purchase: { lines: { some: { productName: { contains: filters.q, mode: "insensitive" } } } } }] } : {}),
  };
}

// ONE filter definition shared by getGoodsReceiptsPage (the on-screen list) and getGoodsReceivedExportData
// (totals + export), so a search can never match a different set of rows in the list than in
// the totals/export. Authorization scope is part of it, never optional.
export function goodsReceivedWhere(filters: GoodsReceivedExportFilters, access: BranchAccess): Prisma.GoodsReceiptWhereInput {
  return {
    ...branchWhere(access),
    ...(filters.q ? { OR: [{ supplier: { name: { contains: filters.q, mode: "insensitive" } } }, { branch: { name: { contains: filters.q, mode: "insensitive" } } }] } : {}),
  };
}

// ONE filter definition shared by getCustomerSalesPage (the on-screen list) and getCustomerSalesExportData
// (totals + export), so a search can never match a different set of rows in the list than in
// the totals/export. Authorization scope is part of it, never optional.
export function customerSalesWhere(filters: CustomerSalesExportFilters, access: BranchAccess): Prisma.CustomerSaleWhereInput {
  return {
    // A branch-restricted user sees ONLY sales of their assigned branches — never another branch's, never a company-wide (branchId NULL) sale. All-branches users: unfiltered, as before.
    ...branchWhere(access),
    ...(filters.from || filters.to ? { date: { ...(filters.from ? { gte: parseBusinessDate(filters.from) } : {}), ...(filters.to ? { lte: endOfBusinessDate(filters.to) } : {}) } } : {}),
    ...(filters.q ? { OR: [{ customer: { name: { contains: filters.q, mode: "insensitive" } } }, { referenceNumber: { contains: filters.q, mode: "insensitive" } }] } : {}),
  };
}

// ONE filter definition shared by getCustomerPaymentsPage (the on-screen list) and getCustomerPaymentsExportData
// (totals + export), so a search can never match a different set of rows in the list than in
// the totals/export. Authorization scope is part of it, never optional.
export function customerPaymentsWhere(filters: CustomerPaymentsExportFilters): Prisma.CustomerPaymentWhereInput {
  return {
    ...(filters.status && filters.status !== "all" ? { status: filters.status } : {}),
    ...(filters.from || filters.to ? { date: { ...(filters.from ? { gte: parseBusinessDate(filters.from) } : {}), ...(filters.to ? { lte: endOfBusinessDate(filters.to) } : {}) } } : {}),
    ...(filters.q ? { OR: [{ customer: { name: { contains: filters.q, mode: "insensitive" } } }, { referenceNumber: { contains: filters.q, mode: "insensitive" } }, { method: { contains: filters.q, mode: "insensitive" } }, { sale: { lines: { some: { productName: { contains: filters.q, mode: "insensitive" } } } } }] } : {}),
  };
}

// ONE filter definition shared by getBranchGoodsSettlementsPage (the on-screen list) and getBranchGoodsSettlementsExportData
// (totals + export), so a search can never match a different set of rows in the list than in
// the totals/export. Authorization scope is part of it, never optional.
export function branchGoodsSettlementsWhere(filters: BranchGoodsSettlementExportFilters, access: BranchAccess): Prisma.BranchGoodsSettlementWhereInput {
  return {
    ...branchWhere(access),
    ...(filters.status && filters.status !== "all" ? { status: filters.status } : {}),
    ...(filters.from || filters.to ? { date: { ...(filters.from ? { gte: parseBusinessDate(filters.from) } : {}), ...(filters.to ? { lte: endOfBusinessDate(filters.to) } : {}) } } : {}),
    ...(filters.q ? { OR: [{ branch: { name: { contains: filters.q, mode: "insensitive" } } }, { notes: { contains: filters.q, mode: "insensitive" } }] } : {}),
  };
}

// Branch-to-Branch Payment (2026-09-23) — ONE row per transfer, visible to anyone who can see
// EITHER branch (a restricted user sees transfers touching any of their branches). `branchId`
// narrows to transfers where that branch is on either side.
export type BranchToBranchExportFilters = { q?: string; status?: string; from?: string; to?: string; branchId?: string };
export function branchToBranchWhere(filters: BranchToBranchExportFilters, access: BranchAccess): Prisma.BranchToBranchPaymentWhereInput {
  const scope: Prisma.BranchToBranchPaymentWhereInput[] = [];
  if (!access.allBranches) scope.push({ OR: [{ fromBranchId: { in: access.branchIds } }, { toBranchId: { in: access.branchIds } }] });
  if (filters.branchId && filters.branchId !== "all") scope.push({ OR: [{ fromBranchId: filters.branchId }, { toBranchId: filters.branchId }] });
  if (filters.q) scope.push({ OR: [{ fromBranch: { name: { contains: filters.q, mode: "insensitive" } } }, { toBranch: { name: { contains: filters.q, mode: "insensitive" } } }, { referenceNumber: { contains: filters.q, mode: "insensitive" } }, { method: { contains: filters.q, mode: "insensitive" } }] });
  return {
    ...(filters.status && filters.status !== "all" ? { status: filters.status } : {}),
    ...(filters.from || filters.to ? { date: { ...(filters.from ? { gte: parseBusinessDate(filters.from) } : {}), ...(filters.to ? { lte: endOfBusinessDate(filters.to) } : {}) } } : {}),
    ...(scope.length ? { AND: scope } : {}),
  };
}
