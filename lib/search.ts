import "server-only";
import { prisma } from "./db";
import { getEffectivePermissions } from "./permissions";
import type { PermissionMap } from "./permissionTypes";
import { REPORTS } from "./reports";
import { distributionNumber, companyExpenseNumber, fmtDate } from "./format";
import { getBranchAccess, branchWhere } from "./branchAccess";

// Global search — every query below reads straight from the database on each call (no
// cache, no denormalized search index to keep in sync). For this dataset's size that is
// the simplest correct design: a result is stale only for as long as the request itself
// takes, and every create/update/delete is reflected on the very next search.
//
// Case-insensitivity: Postgres's default `contains` is case-SENSITIVE (unlike SQLite, which
// defaulted to case-insensitive for ASCII) — every text match below goes through `ci()`,
// which adds `mode: "insensitive"`, to keep search behavior unchanged across the migration.
function ci(value: string) {
  return { contains: value, mode: "insensitive" as const };
}

export type SearchResult = {
  module: string;
  id: string;
  title: string;
  subtitle: string;
  createdAt: Date | null;
  status: string | null;
  href: string;
  rank: number; // lower = more relevant; used to order results, not shown to the user
};

function parseKeywords(q: string): string[] {
  return q.trim().split(/\s+/).filter(Boolean).slice(0, 6);
}

// Every keyword must match at least one of the given fields (AND of per-keyword ORs) —
// standard "all these words, any order, any field" multi-keyword search.
function keywordWhere<T extends object>(keywords: string[], fieldsFor: (k: string) => T[]): { AND: { OR: T[] }[] } {
  return { AND: keywords.map((k) => ({ OR: fieldsFor(k) })) };
}

// Exact/prefix title matches rank above pure substring matches, most recent first as a tiebreak.
function rankOf(title: string, keywords: string[], createdAt: Date | null): number {
  const t = title.toLowerCase();
  const q = keywords.join(" ").toLowerCase();
  const base = t.startsWith(q) ? 0 : t.includes(q) ? 1 : 2;
  return base * 1e15 - (createdAt?.getTime() ?? 0);
}

const TAKE = 8;

export async function globalSearch(rawQuery: string, userId: string, roleKey: string | null | undefined): Promise<SearchResult[]> {
  const keywords = parseKeywords(rawQuery);
  if (keywords.length === 0) return [];

  const perms: PermissionMap = await getEffectivePermissions(userId);
  const can = (m: keyof PermissionMap) => perms[m]?.view;
  // Branch-level row security is a second, independent dimension on top of the module RBAC
  // above (see lib/branchAccess.ts) — every query below that touches a branch-owned table
  // mirrors the exact same branchWhere/OR shape its own list page already applies, so a
  // branch-restricted user can never surface through search a row they couldn't see on that
  // page directly.
  const access = await getBranchAccess(userId, roleKey);

  const tasks: Promise<SearchResult[]>[] = [];

  if (can("products")) {
    tasks.push(
      prisma.product.findMany({
        where: keywordWhere(keywords, (k) => [
          { name: ci(k) },
          { barcode: ci(k) },
          { category: { name: ci(k) } },
        ]),
        include: { category: true },
        take: TAKE,
      }).then((rows) => rows.map((p) => ({
        module: "Products", id: p.id, title: p.name,
        subtitle: [p.category?.name, p.unit, p.barcode].filter(Boolean).join(" · "),
        createdAt: p.createdAt, status: p.status, href: "/products",
        rank: rankOf(p.name, keywords, p.createdAt),
      })))
    );
  }

  if (can("branches")) {
    tasks.push(
      prisma.branch.findMany({
        where: keywordWhere(keywords, (k) => [{ name: ci(k) }, { manager: ci(k) }]),
        take: TAKE,
      }).then((rows) => rows.map((b) => ({
        module: "Branches", id: b.id, title: b.name,
        subtitle: b.manager ? `Manager: ${b.manager}` : b.type,
        createdAt: b.createdAt, status: b.active ? "Active" : "Inactive", href: "/branches",
        rank: rankOf(b.name, keywords, b.createdAt),
      })))
    );
  }

  if (can("suppliers")) {
    tasks.push(
      prisma.supplier.findMany({
        where: keywordWhere(keywords, (k) => [
          { name: ci(k) }, { company: ci(k) },
          { contactPerson: ci(k) }, { phone: ci(k) },
        ]),
        take: TAKE,
      }).then((rows) => rows.map((s) => ({
        module: "Suppliers", id: s.id, title: s.name,
        subtitle: [s.company, s.contactPerson, s.phone].filter(Boolean).join(" · "),
        createdAt: s.createdAt, status: s.status, href: "/suppliers",
        rank: rankOf(s.name, keywords, s.createdAt),
      })))
    );

    tasks.push(
      prisma.supplierPayment.findMany({
        where: { ...branchWhere(access), ...keywordWhere(keywords, (k) => [
          { supplier: { name: ci(k) } }, { referenceNumber: ci(k) },
          { notes: ci(k) }, { method: ci(k) },
        ]) },
        include: { supplier: true },
        take: TAKE,
      }).then((rows) => rows.map((p) => ({
        module: "Supplier Payments", id: p.id,
        title: `${p.supplier.name} — ${[p.amountCdf > 0 ? `${p.amountCdf} CDF` : null, p.amountUsd > 0 ? `$${p.amountUsd}` : null].filter(Boolean).join(" · ")}`,
        subtitle: [p.method, p.referenceNumber].filter(Boolean).join(" · "),
        createdAt: p.createdAt, status: p.status, href: "/suppliers/payments",
        rank: rankOf(p.supplier.name, keywords, p.createdAt),
      })))
    );

    tasks.push(
      prisma.supplierPurchase.findMany({
        where: keywordWhere(keywords, (k) => [
          { supplier: { name: ci(k) } }, { invoiceNumber: ci(k) }, { notes: ci(k) },
        ]),
        include: { supplier: true },
        take: TAKE,
      }).then((rows) => rows.map((p) => ({
        module: "Supplier Purchases", id: p.id, title: `${p.supplier.name} — ${p.currency} ${p.totalAmount}`,
        subtitle: [
          p.invoiceNumber ? `Invoice ${p.invoiceNumber}` : null,
          p.dueDate ? `Due ${fmtDate(p.dueDate)}` : null,
          p.attachment ? "📎 Attachment" : null,
        ].filter(Boolean).join(" · "),
        createdAt: p.createdAt, status: null, href: "/suppliers/purchases",
        rank: rankOf(p.supplier.name, keywords, p.createdAt),
      })))
    );

    tasks.push(
      prisma.goodsReceipt.findMany({
        where: { ...branchWhere(access), ...keywordWhere(keywords, (k) => [
          { supplier: { name: ci(k) } }, { branch: { name: ci(k) } }, { note: ci(k) },
        ]) },
        include: { supplier: true, branch: true, purchases: { select: { id: true } } },
        take: TAKE,
      }).then((rows) => rows.map((g) => ({
        module: "Goods Received", id: g.id, title: `${g.supplier.name} → ${g.branch.name}`,
        subtitle: [
          g.note || "Goods receipt",
          g.attachment ? "📎 Attachment" : null,
          g.purchases.length > 0 ? "Invoiced" : null,
        ].filter(Boolean).join(" · "),
        createdAt: g.createdAt, status: null, href: "/suppliers/goods-received",
        rank: rankOf(g.supplier.name, keywords, g.createdAt),
      })))
    );
  }

  if (can("daily-reports")) {
    tasks.push(
      prisma.dailyReport.findMany({
        where: { deletedAt: null, ...branchWhere(access), ...keywordWhere(keywords, (k) => [
          { branch: { name: ci(k) } }, { note: ci(k) },
        ]) },
        include: { branch: true },
        take: TAKE,
      }).then((rows) => rows.map((r) => ({
        module: "Daily Reports", id: r.id, title: `${r.branch.name} — ${r.date.toISOString().slice(0, 10)}`,
        subtitle: r.note || `${r.cashCdf} CDF collected`,
        createdAt: r.createdAt, status: r.status, href: "/reports-daily",
        rank: rankOf(r.branch.name, keywords, r.createdAt),
      })))
    );

    // Expenses are children of Daily Reports (no separate module/page) — gated on the same
    // permission, surfaced under the Finance page where they're actually shown.
    tasks.push(
      prisma.expense.findMany({
        where: { report: { deletedAt: null, ...branchWhere(access) }, ...keywordWhere(keywords, (k) => [{ description: ci(k) }]) },
        include: { report: { include: { branch: true } } },
        take: TAKE,
      }).then((rows) => rows.map((e) => ({
        module: "Expenses", id: e.id, title: e.description || "Expense",
        subtitle: `${e.report.branch.name} · ${e.currency} ${e.amount}`,
        createdAt: e.report.createdAt, status: e.report.status, href: "/finance",
        rank: rankOf(e.description, keywords, e.report.createdAt),
      })))
    );
  }

  if (can("inventory")) {
    tasks.push(
      prisma.stockMovement.findMany({
        where: { ...branchWhere(access), ...keywordWhere(keywords, (k) => [
          { product: { name: ci(k) } }, { branch: { name: ci(k) } }, { type: ci(k) },
        ]) },
        include: { product: true, branch: true },
        take: TAKE,
      }).then((rows) => rows.map((m) => ({
        module: "Inventory", id: m.id, title: `${m.product?.name ?? "Stock"} · ${m.branch.name}`,
        subtitle: `${m.type} · ${m.quantity}`,
        createdAt: m.date, status: m.type, href: "/inventory",
        rank: rankOf(m.product?.name ?? m.branch.name, keywords, m.date),
      })))
    );
  }

  if (can("product-distribution")) {
    // Distributions have no single branchId — a distribution touches a caller's authorized
    // branches if it's FROM their warehouse or has a line TO one of their branches, the exact
    // same OR shape getDistributions (lib/distribution.ts) already uses for its own branchIds
    // filter.
    const distributionBranchFilter = access.allBranches ? {} : {
      OR: [{ warehouseBranchId: { in: access.branchIds } }, { lines: { some: { destinationBranchId: { in: access.branchIds } } } }],
    };
    tasks.push(
      prisma.distribution.findMany({
        where: { ...distributionBranchFilter, ...keywordWhere(keywords, (k) => [
          { warehouseBranch: { name: ci(k) } }, { lines: { some: { destinationBranch: { name: ci(k) } } } },
          { status: ci(k) }, { note: ci(k) },
          { lines: { some: { product: { name: ci(k) } } } },
        ]) },
        include: { warehouseBranch: true, lines: { include: { destinationBranch: true } } },
        take: TAKE,
      }).then((rows) => rows.map((d) => {
        const branchNames = [...new Set(d.lines.map((l) => l.destinationBranch.name))].sort((a, b) => a.localeCompare(b));
        const branchLabel = branchNames.length <= 2 ? branchNames.join(", ") : `${branchNames.length} branches`;
        return {
          module: "Product Distribution", id: d.id,
          title: `${distributionNumber(d.seq)} — ${d.warehouseBranch.name} → ${branchLabel}`,
          subtitle: d.note || d.status,
          createdAt: d.createdAt, status: d.status, href: `/product-distribution/${d.id}`,
          rank: rankOf(`${d.warehouseBranch.name} ${branchNames.join(" ")}`, keywords, d.createdAt),
        };
      }))
    );
  }

  if (can("expense-management")) {
    // Same exclusion as getCompanyExpenses(lib/expenses.ts): a branch-restricted caller never
    // sees a branchId=null "company-wide" expense either — {in:[...]} doesn't match null.
    const companyExpenseBranchFilter = access.allBranches ? {} : { branchId: { in: access.branchIds } };
    tasks.push(
      prisma.companyExpense.findMany({
        where: { ...companyExpenseBranchFilter, ...keywordWhere(keywords, (k) => [
          { description: ci(k) }, { vendorName: ci(k) }, { category: { name: ci(k) } }, { notes: ci(k) },
        ]) },
        include: { category: true },
        take: TAKE,
      }).then((rows) => rows.map((e) => ({
        module: "Expense Management", id: e.id,
        title: `${companyExpenseNumber(e.seq)} — ${e.category.name}`,
        subtitle: e.description,
        createdAt: e.createdAt, status: e.status, href: `/finance/expenses/${e.id}`,
        rank: rankOf(e.description, keywords, e.createdAt),
      })))
    );
  }

  if (can("user-management")) {
    tasks.push(
      prisma.user.findMany({
        where: keywordWhere(keywords, (k) => [
          { name: ci(k) }, { email: ci(k) }, { username: ci(k) },
          { roleRef: { name: ci(k) } },
        ]),
        include: { roleRef: true },
        take: TAKE,
      }).then((rows) => rows.map((u) => ({
        module: "Users", id: u.id, title: u.name,
        subtitle: [u.email, u.roleRef.name].filter(Boolean).join(" · "),
        createdAt: u.createdAt, status: u.active ? (u.locked ? "Locked" : "Active") : "Inactive", href: "/users",
        rank: rankOf(u.name, keywords, u.createdAt),
      })))
    );

    tasks.push(
      prisma.role.findMany({
        where: keywordWhere(keywords, (k) => [{ name: ci(k) }, { key: ci(k) }]),
        take: TAKE,
      }).then((rows) => rows.map((r) => ({
        module: "Roles", id: r.id, title: r.name, subtitle: r.key,
        createdAt: r.createdAt, status: null, href: "/users",
        rank: rankOf(r.name, keywords, r.createdAt),
      })))
    );
  }

  if (can("reports")) {
    const q = keywords.join(" ").toLowerCase();
    const staticMatches = REPORTS.filter((r) =>
      keywords.every((k) => `${r.title} ${r.subtitle} ${r.slug}`.toLowerCase().includes(k.toLowerCase()))
    ).map((r) => ({
      module: "Reports", id: r.slug, title: r.title, subtitle: r.subtitle,
      createdAt: null, status: null, href: `/reports?type=${r.slug}`,
      rank: r.title.toLowerCase().startsWith(q) ? 0 : 1,
    }));
    tasks.push(Promise.resolve(staticMatches));
  }

  const settled = await Promise.all(tasks);
  return settled.flat().sort((a, b) => a.rank - b.rank).slice(0, 40);
}
