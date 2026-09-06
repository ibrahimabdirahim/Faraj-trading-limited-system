"use client";
import { useState } from "react";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import { fmtDate } from "@/lib/format";
import { getSupplierStatementAction, getBranchStatementAction } from "@/app/actions";
import StatementLedger, { type LedgerEntity } from "./StatementLedger";
import type { DateRangePreset, AllSuppliersStatement as AllSuppliersStatementData, AllBranchesStatement as AllBranchesStatementData } from "@/lib/statementReport";

type EntityOption = { id: string; name: string };
type ReportKind = "supplier" | "branch";
// The exact filters used to generate `data` — captured at generate() time so PDF/Excel (which
// re-fetches server-side) always matches what's on screen, even if the filter widgets are
// changed afterward without regenerating.
export type UsedFilters = { entityId?: string; preset: DateRangePreset; customFrom: string; customTo: string; currency?: "CDF" | "USD" };
type SupplierResult = { kind: "supplier"; data: AllSuppliersStatementData; usedFilters: UsedFilters };
type BranchResult = { kind: "branch"; data: AllBranchesStatementData; usedFilters: UsedFilters };
type Result = SupplierResult | BranchResult;

const DATE_PRESETS: { key: DateRangePreset; label: string }[] = [
  { key: "today", label: "Today" },
  { key: "yesterday", label: "Yesterday" },
  { key: "week", label: "This Week" },
  { key: "month", label: "This Month" },
  { key: "lastMonth", label: "Last Month" },
  { key: "year", label: "This Year" },
  { key: "custom", label: "Custom Range" },
];

// The single entry point for both Statement of Account report types — replaces the old separate
// Purchase/Payment/Goods Received/Outstanding Balance/Branch Settlement report cards with one
// generator that produces a complete, chronological, running-balance ledger, reusing
// getSupplierStatementAction/getBranchStatementAction (lib/statementReport.ts) for all the math.
//
// Entity selection is OPTIONAL for both types: leaving it on "All Suppliers"/"All Branches"
// generates one continuous ledger covering every entity (StatementLedger, grouped by a subtle
// separator row per entity — never a separate card per entity). Picking one just narrows that
// same ledger to a single entity — same renderer either way, so "all" and "one" can never look
// or behave differently from each other.
export default function StatementWorkspace({
  suppliers, branches, companyName, companyLogo, canSupplier = true, canBranch = true,
}: {
  suppliers: EntityOption[]; branches: EntityOption[]; companyName: string; companyLogo: string;
  canSupplier?: boolean; canBranch?: boolean;
}) {
  const [kind, setKind] = useState<ReportKind>(canSupplier ? "supplier" : "branch");
  const [entityMode, setEntityMode] = useState<"all" | "one">("all");
  const [entityId, setEntityId] = useState("");
  const [preset, setPreset] = useState<DateRangePreset>("month");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  // A statement is always entirely one currency — there is no "Both Currencies" mixed table.
  const [currency, setCurrency] = useState<"CDF" | "USD">("CDF");
  const [result, setResult] = useState<Result | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const entities = kind === "supplier" ? suppliers : branches;
  const entityLabel = kind === "supplier" ? "Supplier" : "Branch";
  const allLabel = kind === "supplier" ? "All Suppliers" : "All Branches";

  function changeKind(next: ReportKind) {
    setKind(next); setEntityMode("all"); setEntityId(""); setResult(null); setError(null);
  }

  function changeEntityMode(next: "all" | "one") {
    setEntityMode(next);
    if (next === "all") setEntityId("");
  }

  async function generate() {
    if (entityMode === "one" && !entityId) { setError(`Choose a ${entityLabel.toLowerCase()} first.`); return; }
    if (preset === "custom" && (!customFrom || !customTo)) { setError("Choose both a start and end date for the custom range."); return; }
    setLoading(true); setError(null);
    try {
      // selectStatements() (lib/statementReport.ts) guarantees the requested currency's own
      // statement always appears, and ALSO returns the other currency's real statement when it
      // has one — needed so StatementLedger can build the other currency's transactions as
      // reference rows inside this (primary-currency-only) statement. Nothing about the fold/
      // balance math changes; this is the same data-fetching path already used before "Both
      // Currencies" existed.
      const usedFilters: UsedFilters = { entityId: entityId || undefined, preset, customFrom, customTo, currency };
      if (kind === "supplier") {
        const res = await getSupplierStatementAction({ supplierId: entityId || undefined, preset, customFrom, customTo, currency });
        if ("error" in res) { setError(res.error); setResult(null); return; }
        setResult({ kind: "supplier", data: res, usedFilters });
      } else {
        const res = await getBranchStatementAction({ branchId: entityId || undefined, preset, customFrom, customTo, currency });
        if ("error" in res) { setError(res.error); setResult(null); return; }
        setResult({ kind: "branch", data: res, usedFilters });
      }
    } catch {
      setError("Could not generate the statement. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  const periodLabel = result
    ? preset === "custom" && customFrom && customTo
      ? `${fmtDate(new Date(customFrom + "T00:00:00"))} – ${fmtDate(new Date(customTo + "T00:00:00"))}`
      : `${fmtDate(result.data.from)} – ${fmtDate(new Date(result.data.to.getTime() - 86400000))}`
    : "";

  const ledgerEntities: LedgerEntity[] | null = result
    ? result.kind === "supplier"
      ? result.data.suppliers.map((s) => ({ id: s.supplier.id, name: s.supplier.name, statements: s.statements }))
      : result.data.branches.map((b) => ({ id: b.branch.id, name: b.branch.name, statements: b.statements }))
    : null;

  return (
    <>
      <div className="card statement-workspace no-print" style={{ marginBottom: 18 }}>
        <div className="card-head" style={{ padding: "14px 16px 10px" }}>
          <div><h3 style={{ fontSize: 15 }}>Reports</h3><div className="sub">Business financial statements</div></div>
          <Link href="/reports/statement-history" className="btn" style={{ marginLeft: "auto" }}><Icon name="history" size={14} className="ico" />Saved Statements</Link>
        </div>
        <div className="statement-filters">
          <div className="statement-type-toggle">
            {canSupplier && <button type="button" className={`rank-filter-btn ${kind === "supplier" ? "active" : ""}`} onClick={() => changeKind("supplier")}><Icon name="truck" size={14} className="ico" />Supplier Statement</button>}
            {canBranch && <button type="button" className={`rank-filter-btn ${kind === "branch" ? "active" : ""}`} onClick={() => changeKind("branch")}><Icon name="building" size={14} className="ico" />Branch Statement</button>}
          </div>

          <div className="statement-field">
            <span>{entityLabel}</span>
            <div className="statement-pill-row">
              <button type="button" className={`rank-filter-btn ${entityMode === "all" ? "active" : ""}`} onClick={() => changeEntityMode("all")}>{allLabel}</button>
              <button type="button" className={`rank-filter-btn ${entityMode === "one" ? "active" : ""}`} onClick={() => changeEntityMode("one")}>Select One {entityLabel}</button>
            </div>
            {entityMode === "one" && (
              <select className="field" value={entityId} onChange={(e) => setEntityId(e.target.value)} style={{ marginTop: 8 }}>
                <option value="" disabled>Choose a {entityLabel.toLowerCase()}…</option>
                {entities.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
              </select>
            )}
          </div>

          <div className="statement-field">
            <span>Date</span>
            <div className="statement-pill-row">
              {DATE_PRESETS.map((p) => (
                <button key={p.key} type="button" className={`rank-filter-btn ${preset === p.key ? "active" : ""}`} onClick={() => setPreset(p.key)}>{p.label}</button>
              ))}
            </div>
            {preset === "custom" && (
              <div className="statement-custom-range">
                <input type="date" className="field" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} />
                <span>to</span>
                <input type="date" className="field" value={customTo} onChange={(e) => setCustomTo(e.target.value)} />
              </div>
            )}
          </div>

          <div className="statement-field">
            <span>Currency</span>
            <div className="statement-pill-row">
              {(["CDF", "USD"] as const).map((c) => (
                <button key={c} type="button" className={`rank-filter-btn ${currency === c ? "active" : ""}`} onClick={() => setCurrency(c)}>{c} Statement</button>
              ))}
            </div>
          </div>

          {error && <p style={{ color: "var(--crit)", fontSize: 12.5, margin: 0 }}>{error}</p>}

          <button type="button" className="btn btn-primary" disabled={loading} onClick={generate} style={{ alignSelf: "flex-start" }}>
            {loading ? "Generating…" : <><Icon name="report" size={15} className="ico" />Generate {entityLabel} Statement</>}
          </button>
        </div>
      </div>

      {result && ledgerEntities && (
        <StatementLedger
          kind={result.kind}
          entities={ledgerEntities}
          companyName={companyName} companyLogo={companyLogo}
          periodLabel={periodLabel} generatedAt={result.data.generatedAt}
          usedFilters={result.usedFilters}
        />
      )}
    </>
  );
}
