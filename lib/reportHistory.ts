// Report History / "All Reports" — persists an exact snapshot of a generated report so it can
// be reopened, re-downloaded, or re-printed later producing the very same figures, even if the
// underlying transactions have since been edited or deleted. See GeneratedReport in
// schema.prisma and generateReport in app/actions.ts for how a row gets created.
import { prisma } from "./db";
import type { ReportFilters, ReportTable } from "./reports";
import { canAccessBranch, type BranchAccess } from "./branchAccess";

// Revives the Date fields that don't survive a JSON round-trip — same tolerant shape already
// used by ReportDocumentTable (generatedAt as string|Date), extended to the nested
// branchStatement.reportDate which is the only other raw Date in a ReportTable.
export function reviveReportTable(raw: ReportTable): ReportTable {
  return {
    ...raw,
    generatedAt: new Date(raw.generatedAt),
    branchStatement: raw.branchStatement ? { ...raw.branchStatement, reportDate: new Date(raw.branchStatement.reportDate) } : undefined,
  };
}

export async function saveGeneratedReport(opts: { table: ReportTable; filters: ReportFilters; filterLabel: string; userId: string }): Promise<{ id: string; documentNo: string }> {
  const { table, filters, filterLabel, userId } = opts;
  const row = await prisma.generatedReport.create({
    data: {
      slug: table.slug,
      title: table.title,
      documentNo: table.documentNo,
      filters: JSON.stringify(filters),
      filterLabel,
      snapshot: JSON.stringify(table),
      generatedById: userId,
    },
  });
  return { id: row.id, documentNo: row.documentNo };
}

export type GeneratedReportRow = {
  id: string;
  slug: string;
  title: string;
  documentNo: string;
  filterLabel: string;
  generatedAt: Date;
  generatedByName: string;
};

// `access`, when given, re-checks the snapshot's OWN branch scope (the `branchId` it was
// generated with, stored verbatim in `row.filters`) against the CURRENT viewer's authorization
// — not just their permission to view this report type. A saved snapshot outlives the moment
// it was generated: the generating user's branch assignment (or the viewer opening it now) can
// differ, so this is re-checked on every open/export, never trusted from who created it.
//
// `expectedSlug`, when given, re-checks the snapshot's OWN report type against whatever the
// caller's own authorization check (canAccessReportExport) was actually run against — the
// PDF/Excel/CSV/JSON/print routes all resolve `historyId` under a URL `[type]` segment that's
// independent of the row it's fetching. Without this, a caller authorized only for a
// low-privilege report type (e.g. "company-expense") could pass the `historyId` of a
// higher-privilege snapshot (e.g. a Finance/Cash report, admin-only per
// REPORT_EXPORT_ROLE_KEYS) and receive its real figures: the export-gate check would pass
// (checked against the URL's type, which the caller IS authorized for) while the returned
// document is for a completely different, more sensitive report type. The History detail page
// (`app/(app)/reports/history/[id]/page.tsx`) has no separate "expected type" — the id itself
// is the source of truth there — so it doesn't pass this.
//
// Unauthorized (either check) is treated identically to "row doesn't exist" (returns null) —
// every one of this function's callers already has a "historical is null" 404/AccessDenied
// path, so no report data, branch name, or figure is ever assembled into a response before
// this check runs, let alone sent to the client.
export async function getGeneratedReport(id: string, access?: BranchAccess, expectedSlug?: string): Promise<{ table: ReportTable; generatedByName: string; generatedAt: Date; filterLabel: string } | null> {
  const row = await prisma.generatedReport.findFirst({ where: { id, deletedAt: null }, include: { generatedBy: true } });
  if (!row) return null;
  if (expectedSlug && row.slug !== expectedSlug) return null;
  if (access) {
    let snapshotFilters: ReportFilters;
    try {
      snapshotFilters = JSON.parse(row.filters) as ReportFilters;
    } catch {
      // Malformed filters JSON — fail closed exactly like the malformed-snapshot case below,
      // not open.
      return null;
    }
    // A "My Assigned Branches" snapshot stores branchIds (a list), not branchId — generateReport
    // (app/actions.ts) now persists the RESOLVED filters, so this is always populated correctly
    // for a restricted caller's multi-branch snapshot. The current viewer must be authorized for
    // EVERY branch the snapshot covers (their own assignment may have shrunk since it was
    // generated), not just overlap with one of them.
    if (snapshotFilters.branchIds && snapshotFilters.branchIds.length > 0) {
      const authorized = access.allBranches || snapshotFilters.branchIds.every((id) => access.branchIds.includes(id));
      if (!authorized) return null;
    } else if (!canAccessBranch(access, snapshotFilters.branchId)) {
      // No branchId/branchIds on the stored filters means this snapshot was generated as
      // company-wide ("All Branches") — only an allBranches viewer may reopen it.
      return null;
    }
  }
  // The snapshot is a JSON.stringify'd ReportTable with no schema/version tag — if a stored
  // snapshot predates a ReportTable shape change, fail closed (treat as "not found", same as a
  // missing row) rather than let a malformed object crash deep in ReportDocument/ReportPreview.
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.snapshot);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as ReportTable).columns) || !Array.isArray((parsed as ReportTable).rows)) {
    return null;
  }
  return { table: reviveReportTable(parsed as ReportTable), generatedByName: row.generatedBy?.name ?? "—", generatedAt: row.generatedAt, filterLabel: row.filterLabel };
}

export async function listGeneratedReports(opts: {
  search?: string;
  from?: Date;
  to?: Date;
  slug?: string;
  slugIn?: string[]; // visibility whitelist — e.g. a user who can only see supplier-domain reports
  generatedById?: string;
  sort?: "newest" | "oldest";
  take?: number;
}): Promise<GeneratedReportRow[]> {
  const { search, from, to, slug, slugIn, generatedById, sort = "newest", take = 200 } = opts;
  // A specific slug filter and a visibility whitelist can both be present at once (e.g. a
  // supplier-only user narrows the type dropdown to one supplier report) — intersect them into
  // one effective list rather than letting one silently overwrite the other.
  const effectiveSlugs = slug ? (slugIn ? (slugIn.includes(slug) ? [slug] : []) : [slug]) : slugIn;
  const rows = await prisma.generatedReport.findMany({
    where: {
      deletedAt: null,
      ...(effectiveSlugs ? { slug: { in: effectiveSlugs } } : {}),
      ...(generatedById ? { generatedById } : {}),
      ...(from && to ? { generatedAt: { gte: from, lt: to } } : {}),
      ...(search ? { OR: [{ title: { contains: search, mode: "insensitive" } }, { documentNo: { contains: search, mode: "insensitive" } }, { filterLabel: { contains: search, mode: "insensitive" } }] } : {}),
    },
    include: { generatedBy: true },
    orderBy: { generatedAt: sort === "oldest" ? "asc" : "desc" },
    take,
  });
  return rows.map((r) => ({
    id: r.id, slug: r.slug, title: r.title, documentNo: r.documentNo, filterLabel: r.filterLabel,
    generatedAt: r.generatedAt, generatedByName: r.generatedBy?.name ?? "—",
  }));
}

export async function softDeleteGeneratedReport(id: string, userId: string, reason: string): Promise<void> {
  await prisma.generatedReport.update({
    where: { id },
    data: { deletedAt: new Date(), deletedById: userId, deletionReason: reason },
  });
}
