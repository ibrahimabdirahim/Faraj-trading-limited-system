import "server-only";
import { prisma } from "./db";
import { getEffectivePermissions } from "./permissions";
import type { PermissionMap } from "./permissionTypes";
import { REPORTS } from "./reports";
import { companyExpenseNumber, fmtDate, fmtDateInput, warehouseDisplayName } from "./format";
import { getBranchAccess, branchWhere, branchIdWhere } from "./branchAccess";
import { ADMIN_TIER_ROLE_KEYS, type RoleKey } from "./permissionTypes";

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

// Exact title matches rank first, then prefix matches, then pure substring matches — most recent
// first as a tiebreak within each tier.
function rankOf(title: string, keywords: string[], createdAt: Date | null): number {
  const t = title.toLowerCase();
  const q = keywords.join(" ").toLowerCase();
  // Exact equality is its own top tier: typing a record's full name must surface THAT record even
  // when many newer records merely start with the same words.
  const base = t === q ? 0 : t.startsWith(q) ? 1 : t.includes(q) ? 2 : 3;
  return base * 1e15 - (createdAt?.getTime() ?? 0);
}

// TAKE is how many candidates each module READS; PER_MODULE is how many it SHOWS. They must differ:
// every query is ordered newest-first, so reading only as many rows as are shown would let nine
// recent "Cement …" products push out an older product named exactly "Cement" before rankOf —
// which exists precisely to put that exact match first — ever saw it.
const TAKE = 60;
const PER_MODULE = 8;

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
  const isAdminTier = ADMIN_TIER_ROLE_KEYS.includes(roleKey as RoleKey);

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
        orderBy: { createdAt: "desc" },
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
    // The warehouse-type Branch's real stored name/manager (see database/prisma/seed.ts) may not
    // contain the words "central"/"stock" at all — a plain `contains` match against those raw
    // fields alone would make it undiscoverable by its own business-facing display name (see
    // warehouseDisplayName in lib/format.ts). Supplementing with a direct `type: "warehouse"`
    // match whenever the query itself looks like it's asking about Central Stock keeps it
    // discoverable without touching the real stored value (2026-09-20 "Standardize Head Office
    // Warehouse Display Name").
    const looksLikeCentralStockQuery = /central|warehouse/i.test(rawQuery);
    tasks.push(
      prisma.branch.findMany({
        // Branch's own primary key is `id`, not `branchId` — branchIdWhere (not branchWhere) is
        // the correct helper here, same as every other direct Branch query in the app. Missing
        // this let a branch-restricted user find another branch's name/manager/active-status
        // through search even though the Branches list page itself would never show it to them.
        where: {
          ...branchIdWhere(access),
          OR: [
            keywordWhere(keywords, (k) => [{ name: ci(k) }, { manager: ci(k) }]),
            ...(looksLikeCentralStockQuery ? [{ type: "warehouse" }] : []),
          ],
        },
        orderBy: { createdAt: "desc" },
        take: TAKE,
      }).then((rows) => rows.map((b) => ({
        module: "Branches", id: b.id, title: warehouseDisplayName(b.name, b.type),
        subtitle: b.manager ? `Manager: ${b.manager}` : b.type,
        createdAt: b.createdAt, status: b.active ? "Active" : "Inactive", href: "/branches",
        rank: rankOf(warehouseDisplayName(b.name, b.type), keywords, b.createdAt),
      })))
    );

    // Give Cash (BranchCashGiven) — cash Faraj handed to a branch; its own module label so it is
    // never listed as a Branch Payment. Same branch scoping as the payments below.
    tasks.push(
      prisma.branchCashGiven.findMany({
        where: { ...branchWhere(access), ...keywordWhere(keywords, (k) => [
          { branch: { name: ci(k) } }, { referenceNumber: ci(k) }, { notes: ci(k) }, { method: ci(k) },
        ]) },
        include: { branch: true },
        orderBy: { createdAt: "desc" },
        take: TAKE,
      }).then((rows) => rows.map((g) => ({
        module: "Give Cash", id: g.id,
        title: `${g.branch.name} — ${[g.amountCdf > 0 ? `${g.amountCdf} CDF` : null, g.amountUsd > 0 ? `$${g.amountUsd}` : null].filter(Boolean).join(" · ")}`,
        subtitle: [g.method, g.referenceNumber].filter(Boolean).join(" · "),
        createdAt: g.createdAt, status: null, href: "/branches/accounts/payments",
        rank: rankOf(g.branch.name, keywords, g.createdAt),
      })))
    );

    tasks.push(
      prisma.branchPayment.findMany({
        where: { ...branchWhere(access), ...keywordWhere(keywords, (k) => [
          { branch: { name: ci(k) } }, { referenceNumber: ci(k) }, { notes: ci(k) }, { method: ci(k) },
        ]) },
        include: { branch: true },
        orderBy: { createdAt: "desc" },
        take: TAKE,
      }).then((rows) => rows.map((p) => ({
        module: "Branch Payments", id: p.id,
        title: `${p.branch.name} — ${[p.amountCdf > 0 ? `${p.amountCdf} CDF` : null, p.amountUsd > 0 ? `$${p.amountUsd}` : null].filter(Boolean).join(" · ")}`,
        subtitle: [p.method, p.referenceNumber].filter(Boolean).join(" · "),
        createdAt: p.createdAt, status: p.status, href: "/branches/accounts/payments",
        rank: rankOf(p.branch.name, keywords, p.createdAt),
      })))
    );

    tasks.push(
      prisma.branchGoodsDispatch.findMany({
        where: { ...branchWhere(access), ...keywordWhere(keywords, (k) => [
          { branch: { name: ci(k) } }, { notes: ci(k) },
        ]) },
        include: { branch: true },
        orderBy: { createdAt: "desc" },
        take: TAKE,
      }).then((rows) => rows.map((d) => ({
        module: "Branch Goods Dispatch", id: d.id, title: `${d.branch.name} — ${d.currency} ${d.totalValue}`,
        subtitle: d.notes || "Goods dispatch",
        createdAt: d.createdAt, status: d.status, href: "/branches/accounts/dispatch",
        rank: rankOf(d.branch.name, keywords, d.createdAt),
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
        orderBy: { createdAt: "desc" },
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
        orderBy: { createdAt: "desc" },
        take: TAKE,
      }).then((rows) => rows.map((p) => ({
        // A Receive Cash row (cash IN from the supplier) is listed under its own label.
        module: p.kind === "receive_cash" ? "Receive Cash" : "Supplier Payments", id: p.id,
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
        orderBy: { createdAt: "desc" },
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
        orderBy: { createdAt: "desc" },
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

    tasks.push(
      prisma.supplierGoodsSettlement.findMany({
        where: { ...branchWhere(access), ...keywordWhere(keywords, (k) => [
          { supplier: { name: ci(k) } }, { branch: { name: ci(k) } }, { notes: ci(k) },
        ]) },
        include: { supplier: true, branch: true },
        orderBy: { createdAt: "desc" },
        take: TAKE,
      }).then((rows) => rows.map((s) => ({
        module: "Supplier Goods Settlements", id: s.id, title: `${s.supplier.name} → ${s.branch.name}`,
        subtitle: [`${s.currency} ${s.totalValue}`, s.notes].filter(Boolean).join(" · "),
        createdAt: s.createdAt, status: s.status, href: "/suppliers/goods-settlement",
        rank: rankOf(s.supplier.name, keywords, s.createdAt),
      })))
    );

    // Declarer/DeclarerPayment (2026-09-12) — same "suppliers" permission gate as every other
    // block in this if (a Declarer is a financial party in that same domain — established
    // throughout the 2026-09-11/12 Declarer feature work), mirroring the Supplier/SupplierPayment
    // blocks immediately above field-for-field. This was a genuine gap: Declarers/Declarer
    // Payments were never previously searchable at all.
    tasks.push(
      prisma.declarer.findMany({
        where: keywordWhere(keywords, (k) => [
          { name: ci(k) }, { company: ci(k) },
          { contactPerson: ci(k) }, { phone: ci(k) },
        ]),
        orderBy: { createdAt: "desc" },
        take: TAKE,
      }).then((rows) => rows.map((d) => ({
        module: "Declarers", id: d.id, title: d.name,
        subtitle: [d.company, d.contactPerson, d.phone].filter(Boolean).join(" · "),
        createdAt: d.createdAt, status: d.status, href: "/suppliers/declarers",
        rank: rankOf(d.name, keywords, d.createdAt),
      })))
    );

    tasks.push(
      // Declarer Payments are company-wide, not branch-owned (see getDeclarerPaymentsPage's own
      // comment) — no branchWhere(access) needed, unlike SupplierPayment above.
      prisma.declarerPayment.findMany({
        where: keywordWhere(keywords, (k) => [
          { declarer: { name: ci(k) } }, { referenceNumber: ci(k) },
          { notes: ci(k) }, { method: ci(k) },
        ]),
        include: { declarer: true },
        orderBy: { createdAt: "desc" },
        take: TAKE,
      }).then((rows) => rows.map((p) => ({
        module: "Declarer Payments", id: p.id,
        title: `${p.declarer.name} — ${[p.amountCdf > 0 ? `${p.amountCdf} CDF` : null, p.amountUsd > 0 ? `$${p.amountUsd}` : null].filter(Boolean).join(" · ")}`,
        subtitle: [p.method, p.referenceNumber].filter(Boolean).join(" · "),
        createdAt: p.createdAt, status: p.status, href: "/suppliers/payments",
        rank: rankOf(p.declarer.name, keywords, p.createdAt),
      })))
    );
  }

  // Customer/CustomerSale/CustomerPayment (§21 of the Customers feature spec: "Search: Customer
  // Name, Phone, Email, Sale Reference, Payment Reference") — its own "customers" permission
  // module (a Customer is its own independent operation, never folded into Suppliers — see
  // permissionTypes.ts's own comment), mirroring the Supplier/Declarer blocks above field-for-field.
  if (can("customers")) {
    tasks.push(
      prisma.customer.findMany({
        where: keywordWhere(keywords, (k) => [
          { name: ci(k) }, { company: ci(k) },
          { phone: ci(k) }, { email: ci(k) },
        ]),
        orderBy: { createdAt: "desc" },
        take: TAKE,
      }).then((rows) => rows.map((c) => ({
        module: "Customers", id: c.id, title: c.name,
        subtitle: [c.company, c.phone, c.email].filter(Boolean).join(" · "),
        createdAt: c.createdAt, status: c.status, href: "/customers",
        rank: rankOf(c.name, keywords, c.createdAt),
      })))
    );

    tasks.push(
      prisma.customerSale.findMany({
        where: { voidedAt: null, ...keywordWhere(keywords, (k) => [
          { customer: { name: ci(k) } }, { referenceNumber: ci(k) }, { notes: ci(k) },
        ]) },
        include: { customer: true },
        orderBy: { createdAt: "desc" },
        take: TAKE,
      }).then((rows) => rows.map((s) => ({
        module: "Customer Sales", id: s.id,
        title: `${s.customer.name} — ${[s.amountUsd > 0 ? `$${s.amountUsd}` : null, s.amountCdf > 0 ? `${s.amountCdf} CDF` : null].filter(Boolean).join(" · ")}`,
        subtitle: [s.referenceNumber, fmtDate(s.date)].filter(Boolean).join(" · "),
        createdAt: s.createdAt, status: "Active", href: "/customers/sales",
        rank: rankOf(s.customer.name, keywords, s.createdAt),
      })))
    );

    tasks.push(
      // Customer Payments are company-wide, not branch-owned (see getCustomerPaymentsPage's own
      // comment) — no branchWhere(access) needed, unlike SupplierPayment above.
      prisma.customerPayment.findMany({
        where: keywordWhere(keywords, (k) => [
          { customer: { name: ci(k) } }, { referenceNumber: ci(k) },
          { notes: ci(k) }, { method: ci(k) },
        ]),
        include: { customer: true },
        orderBy: { createdAt: "desc" },
        take: TAKE,
      }).then((rows) => rows.map((p) => ({
        module: "Customer Payments", id: p.id,
        title: `${p.customer.name} — ${[p.amountCdf > 0 ? `${p.amountCdf} CDF` : null, p.amountUsd > 0 ? `$${p.amountUsd}` : null].filter(Boolean).join(" · ")}`,
        subtitle: [p.method, p.referenceNumber].filter(Boolean).join(" · "),
        createdAt: p.createdAt, status: p.status, href: "/customers/payments",
        rank: rankOf(p.customer.name, keywords, p.createdAt),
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
        orderBy: { createdAt: "desc" },
        take: TAKE,
      }).then((rows) => rows.map((r) => ({
        // fmtDateInput (2026-09-16: now UTC calendar-date getters, matching parseBusinessDate's
        // own UTC-anchored storage — see createDailyReport's own `parseBusinessDate(input.date)`,
        // lib/format.ts) — deterministic regardless of the server's ambient timezone.
        module: "Daily Reports", id: r.id, title: `${r.branch.name} — ${fmtDateInput(r.date)}`,
        subtitle: r.note || `${r.cashCdf} CDF collected`,
        createdAt: r.createdAt, status: r.status, href: "/reports-daily",
        rank: rankOf(r.branch.name, keywords, r.createdAt),
      })))
    );

    // Branch Expenses (BranchExpense — reporting only, see its own schema comment) are children
    // of Daily Reports (no separate creation path) — gated on the same permission, surfaced under
    // the Expenses page's own "Branch Expenses" tab where they're actually shown.
    tasks.push(
      prisma.branchExpense.findMany({
        where: { report: { deletedAt: null, ...branchWhere(access) }, ...keywordWhere(keywords, (k) => [{ description: ci(k) }]) },
        include: { report: { include: { branch: true } } },
        orderBy: { report: { createdAt: "desc" } },
        take: TAKE,
      }).then((rows) => rows.map((e) => ({
        module: "Branch Expenses", id: e.id, title: e.description || "Branch Expense",
        subtitle: `${e.report.branch.name} · ${e.category} · ${e.currency} ${e.amount}`,
        createdAt: e.report.createdAt, status: e.report.status, href: "/finance/expenses?tab=branch",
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
        orderBy: { date: "desc" },
        take: TAKE,
      }).then((rows) => rows.map((m) => ({
        module: "Inventory", id: m.id, title: `${m.product?.name ?? "Stock"} · ${m.branch.name}`,
        subtitle: `${m.type} · ${m.quantity}`,
        createdAt: m.date, status: m.type, href: "/inventory",
        rank: rankOf(m.product?.name ?? m.branch.name, keywords, m.date),
      })))
    );
  }

  if (can("expense-management")) {
    // Same exclusion as getCompanyExpenses(lib/expenses.ts): a branch-restricted caller never
    // sees a branchId=null "company-wide" expense either — {in:[...]} doesn't match null.
    // branchWhere(access) — same canonical helper every other block in this file already uses.
    tasks.push(
      prisma.companyExpense.findMany({
        where: { ...branchWhere(access), ...keywordWhere(keywords, (k) => [
          { description: ci(k) }, { vendorName: ci(k) }, { category: { name: ci(k) } }, { notes: ci(k) },
        ]) },
        include: { category: true },
        orderBy: { createdAt: "desc" },
        take: TAKE,
      }).then((rows) => rows.map((e) => ({
        module: "Expenses", id: e.id,
        title: `${companyExpenseNumber(e.seq)} — ${e.category.name}`,
        subtitle: e.description,
        createdAt: e.createdAt, status: e.status, href: `/finance/expenses/${e.id}`,
        rank: rankOf(e.description, keywords, e.createdAt),
      })))
    );
  }

  if (can("tasks")) {
    // Same visibility rule as getTaskList (lib/tasks.ts): a non-admin-tier user only ever sees
    // tasks assigned to them — search must never surface a task through the search bar that the
    // Tasks list itself would hide from this same user.
    tasks.push(
      prisma.task.findMany({
        where: {
          ...(isAdminTier ? branchWhere(access) : { assignedToId: userId }),
          ...keywordWhere(keywords, (k) => [{ title: ci(k) }, { description: ci(k) }]),
        },
        orderBy: { createdAt: "desc" },
        take: TAKE,
      }).then((rows) => rows.map((t) => ({
        module: "Tasks", id: t.id, title: t.title,
        subtitle: [t.category, t.priority].filter(Boolean).join(" · "),
        createdAt: t.createdAt, status: t.status, href: `/tasks-goals/tasks/${t.id}`,
        rank: rankOf(t.title, keywords, t.createdAt),
      })))
    );
  }

  if (can("goals")) {
    // Same visibility rule as getGoalList (lib/goals.ts): a company-wide goal (branchId: null)
    // is visible to everyone with the permission; a branch-scoped goal only to those with
    // access to that branch.
    tasks.push(
      prisma.goal.findMany({
        where: {
          ...(access.allBranches ? {} : { OR: [{ branchId: null }, { branchId: { in: access.branchIds } }] }),
          ...keywordWhere(keywords, (k) => [{ name: ci(k) }, { description: ci(k) }]),
        },
        orderBy: { createdAt: "desc" },
        take: TAKE,
      }).then((rows) => rows.map((g) => ({
        module: "Goals", id: g.id, title: g.name,
        subtitle: [g.category, g.status].filter(Boolean).join(" · "),
        createdAt: g.createdAt, status: g.status, href: `/tasks-goals/goals/${g.id}`,
        rank: rankOf(g.name, keywords, g.createdAt),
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
        orderBy: { createdAt: "desc" },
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
        orderBy: { createdAt: "desc" },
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
  return settled.flatMap((rows) => [...rows].sort((x, y) => x.rank - y.rank).slice(0, PER_MODULE)).sort((a, b) => a.rank - b.rank).slice(0, 40);
}
