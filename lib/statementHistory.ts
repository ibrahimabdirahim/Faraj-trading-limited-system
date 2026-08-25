// Saved Statements — persists an exact snapshot of a generated Statement of Account (Supplier
// Statement / Branch Statement) so it can be reopened, re-downloaded, or re-printed later
// producing the very same figures, even if the underlying transactions have since been recorded,
// edited, or deleted. Mirrors lib/reportHistory.ts's GeneratedReport pattern field-for-field, but
// kept as its own model since a Statement's ledger shape (AllSuppliersStatement/
// AllBranchesStatement) is structurally different from ReportTable and renders through a
// different component (StatementLedger, not ReportPreview). See SavedStatement in schema.prisma.
import "server-only";
import { prisma } from "./db";
import { canAccessBranch, type BranchAccess } from "./branchAccess";
import type { AllSuppliersStatement, AllBranchesStatement, SupplierStatement, BranchStatement, CurrencyStatement, StatementRow } from "./statementReport";

export type StatementFilters = {
  entityId?: string; preset: string; customFrom?: string; customTo?: string; currency?: "CDF" | "USD";
  branchIds?: string[]; // populated only for an "All Branches" save by a branch-restricted user
};

type StatementSnapshot = AllSuppliersStatement | AllBranchesStatement;

// A saved supplier statement's snapshot is frozen text — one generated before the "Payment
// Received" → "Payment Made" rewording still has the old string baked into its row
// descriptions. This remaps it at display time only (view page, PDF/Excel/CSV/Print all read
// through this same revive step) — the stored snapshot JSON itself is never rewritten, so this
// stays a no-op for anything generated after the rename and for branch statements (untouched).
function remapSupplierPaymentLabel(description: string): string {
  return description.startsWith("Payment Received") ? description.replace("Payment Received", "Payment Made") : description;
}

function reviveRow(raw: StatementRow, remapDescription?: (d: string) => string): StatementRow {
  return { ...raw, date: new Date(raw.date), description: remapDescription ? remapDescription(raw.description) : raw.description };
}
function reviveCurrencyStatement(raw: CurrencyStatement, remapDescription?: (d: string) => string): CurrencyStatement {
  return { ...raw, rows: raw.rows.map((r) => reviveRow(r, remapDescription)) };
}
function reviveSupplierStatement(raw: SupplierStatement): SupplierStatement {
  return { ...raw, from: new Date(raw.from), to: new Date(raw.to), generatedAt: new Date(raw.generatedAt), statements: raw.statements.map((s) => reviveCurrencyStatement(s, remapSupplierPaymentLabel)) };
}
function reviveBranchStatement(raw: BranchStatement): BranchStatement {
  return { ...raw, from: new Date(raw.from), to: new Date(raw.to), generatedAt: new Date(raw.generatedAt), statements: raw.statements.map((s) => reviveCurrencyStatement(s)) };
}

// Revives the Date fields that don't survive a JSON round-trip — every `from`/`to`/`generatedAt`
// at the container level, per-entity level, and per-row level.
export function reviveStatementSnapshot(raw: StatementSnapshot, kind: "supplier" | "branch"): StatementSnapshot {
  if (kind === "supplier") {
    const s = raw as AllSuppliersStatement;
    return { ...s, from: new Date(s.from), to: new Date(s.to), generatedAt: new Date(s.generatedAt), suppliers: s.suppliers.map(reviveSupplierStatement) };
  }
  const b = raw as AllBranchesStatement;
  return { ...b, from: new Date(b.from), to: new Date(b.to), generatedAt: new Date(b.generatedAt), branches: b.branches.map(reviveBranchStatement) };
}

export async function saveStatementSnapshot(opts: {
  kind: "supplier" | "branch"; entityName: string; periodLabel: string; currencyLabel: string;
  filters: StatementFilters; snapshot: StatementSnapshot; userId: string;
}): Promise<{ id: string }> {
  const { kind, entityName, periodLabel, currencyLabel, filters, snapshot, userId } = opts;
  const row = await prisma.savedStatement.create({
    data: {
      kind, entityName, periodLabel, currencyLabel,
      filters: JSON.stringify(filters),
      snapshot: JSON.stringify(snapshot),
      generatedById: userId,
    },
  });
  return { id: row.id };
}

export type SavedStatementRow = {
  id: string; kind: "supplier" | "branch"; entityName: string; periodLabel: string; currencyLabel: string;
  generatedAt: Date; generatedByName: string;
};

// `access`, when given, re-checks the snapshot's OWN branch scope (stored verbatim in
// `row.filters`) against the CURRENT viewer's authorization — not just their permission to view
// statements of this kind. A saved snapshot outlives the moment it was generated: the generating
// user's branch assignment (or the viewer opening it now) can differ, so this is re-checked on
// every open/export, never trusted from who created it. Unauthorized is treated identically to
// "row doesn't exist" (returns null) — every caller already has a "null" 404/AccessDenied path,
// so no ledger data is ever assembled before this check runs.
export async function getSavedStatement(id: string, access?: BranchAccess): Promise<{
  kind: "supplier" | "branch"; entityName: string; periodLabel: string; currencyLabel: string;
  filters: StatementFilters; snapshot: StatementSnapshot; generatedByName: string; generatedAt: Date;
} | null> {
  const row = await prisma.savedStatement.findFirst({ where: { id, deletedAt: null }, include: { generatedBy: true } });
  if (!row) return null;
  const kind = row.kind as "supplier" | "branch";

  let filters: StatementFilters;
  try {
    filters = JSON.parse(row.filters) as StatementFilters;
  } catch {
    return null; // malformed filters JSON — fail closed, same as the malformed-snapshot case below
  }

  if (access && kind === "branch") {
    // An "All Branches" snapshot saved by a branch-restricted user stores branchIds (the
    // generating user's own scope at save time) — the current viewer must be authorized for
    // EVERY branch it covers (their own assignment may have shrunk since), not just overlap.
    if (filters.branchIds && filters.branchIds.length > 0) {
      const authorized = access.allBranches || filters.branchIds.every((bid) => access.branchIds.includes(bid));
      if (!authorized) return null;
    } else if (filters.entityId) {
      if (!canAccessBranch(access, filters.entityId)) return null;
    } else if (!access.allBranches) {
      // No branchId/branchIds stored means this was a company-wide "All Branches" save by an
      // unrestricted user — only an allBranches viewer may reopen it.
      return null;
    }
  }

  // The snapshot is a JSON.stringify'd statement with no schema/version tag — if a stored
  // snapshot predates a shape change, fail closed (treat as "not found") rather than let a
  // malformed object crash deep in StatementLedger.
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.snapshot);
  } catch {
    return null;
  }
  const hasEntities = kind === "supplier" ? Array.isArray((parsed as AllSuppliersStatement)?.suppliers) : Array.isArray((parsed as AllBranchesStatement)?.branches);
  if (!parsed || typeof parsed !== "object" || !hasEntities) return null;

  return {
    kind, entityName: row.entityName, periodLabel: row.periodLabel, currencyLabel: row.currencyLabel,
    filters, snapshot: reviveStatementSnapshot(parsed as StatementSnapshot, kind),
    generatedByName: row.generatedBy?.name ?? "—", generatedAt: row.generatedAt,
  };
}

export async function listSavedStatements(access: BranchAccess, opts?: { kind?: "supplier" | "branch"; take?: number }): Promise<SavedStatementRow[]> {
  const rows = await prisma.savedStatement.findMany({
    where: { deletedAt: null, ...(opts?.kind ? { kind: opts.kind } : {}) },
    include: { generatedBy: true },
    orderBy: { generatedAt: "desc" },
    take: opts?.take ?? 200,
  });
  // Branch-restricted users should never even SEE a saved statement outside their assigned
  // branches in the list, not just be blocked from opening it — same re-check as
  // getSavedStatement, applied here at list time too.
  const visible = rows.filter((r) => {
    if (access.allBranches || r.kind !== "branch") return true;
    let filters: StatementFilters;
    try {
      filters = JSON.parse(r.filters) as StatementFilters;
    } catch {
      return false;
    }
    if (filters.branchIds && filters.branchIds.length > 0) return filters.branchIds.every((bid) => access.branchIds.includes(bid));
    if (filters.entityId) return canAccessBranch(access, filters.entityId);
    return false;
  });
  return visible.map((r) => ({
    id: r.id, kind: r.kind as "supplier" | "branch", entityName: r.entityName, periodLabel: r.periodLabel, currencyLabel: r.currencyLabel,
    generatedAt: r.generatedAt, generatedByName: r.generatedBy?.name ?? "—",
  }));
}

export async function softDeleteSavedStatement(id: string, userId: string, reason: string): Promise<void> {
  await prisma.savedStatement.update({
    where: { id },
    data: { deletedAt: new Date(), deletedById: userId, deletionReason: reason },
  });
}
