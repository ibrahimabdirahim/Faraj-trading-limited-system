import type { Prisma } from "@prisma/client";
import { branchWhere, type BranchAccess } from "./branchAccess";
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

export type BranchGoodsDispatchExportFilters = { q?: string; status?: string; from?: string; to?: string };
export type BranchGoodsSettlementExportFilters = { q?: string; status?: string; from?: string; to?: string };
export type CustomerPaymentsExportFilters = { q?: string; from?: string; to?: string; status?: string };
export type CustomerSalesExportFilters = { q?: string; from?: string; to?: string };
export type DailyReportsExportFilters = { q?: string; branchId?: string; status?: string; from?: string; to?: string };
export type DeclarerPaymentsExportFilters = { q?: string; from?: string; to?: string; status?: string };
export type GoodsReceivedExportFilters = { q?: string };
export type GoodsSettlementsExportFilters = { q?: string; status?: string; from?: string; to?: string };
export type SupplierPaymentsExportFilters = { q?: string; from?: string; to?: string; status?: string };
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

// ONE filter definition shared by getGoodsSettlementsPage (the on-screen list) and getGoodsSettlementsExportData
// (totals + export), so a search can never match a different set of rows in the list than in
// the totals/export. Authorization scope is part of it, never optional.
export function goodsSettlementsWhere(filters: GoodsSettlementsExportFilters, access: BranchAccess): Prisma.SupplierGoodsSettlementWhereInput {
  return {
    ...branchWhere(access),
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
export function customerSalesWhere(filters: CustomerSalesExportFilters): Prisma.CustomerSaleWhereInput {
  return {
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
