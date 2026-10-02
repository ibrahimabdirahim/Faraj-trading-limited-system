"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import Icon from "@/components/shared/Icon";
import { fmtDate } from "@/lib/format";
import { getSupplierStatementAction, getBranchStatementAction, getDeclarerStatementAction, getCustomerStatementAction } from "@/app/actions";
import StatementLedger, { type LedgerEntity } from "./StatementLedger";
import { STATEMENT_VIEWS, STATEMENT_VIEW_LABEL, type StatementView } from "@/lib/statementSummary";
import type { DateRangePreset, AllSuppliersStatement as AllSuppliersStatementData, AllBranchesStatement as AllBranchesStatementData, AllDeclarersStatement as AllDeclarersStatementData, AllCustomersStatement as AllCustomersStatementData } from "@/lib/statementReport";

type EntityOption = { id: string; name: string };
type ReportKind = "supplier" | "branch" | "declarer" | "customer";
// The exact filters used to generate `data` — captured at generate() time so PDF/Excel (which
// re-fetches server-side) always matches what's on screen, even if the filter widgets are
// changed afterward without regenerating.
export type UsedFilters = { entityId?: string; preset: DateRangePreset; customFrom: string; customTo: string; currency?: "CDF" | "USD"; view?: StatementView };
type SupplierResult = { kind: "supplier"; data: AllSuppliersStatementData; usedFilters: UsedFilters };
type BranchResult = { kind: "branch"; data: AllBranchesStatementData; usedFilters: UsedFilters };
type DeclarerResult = { kind: "declarer"; data: AllDeclarersStatementData; usedFilters: UsedFilters };
type CustomerResult = { kind: "customer"; data: AllCustomersStatementData; usedFilters: UsedFilters };
type Result = SupplierResult | BranchResult | DeclarerResult | CustomerResult;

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
  suppliers, branches, declarers = [], customers = [], companyName, companyLogo, tz, canSupplier = true, canBranch = true, canDeclarer = true, canCustomer = true, initialKind, initialEntityId, autoGenerate = false, lockEntity = false,
}: {
  suppliers: EntityOption[]; branches: EntityOption[]; declarers?: EntityOption[]; customers?: EntityOption[]; companyName: string; companyLogo: string; tz: string;
  canSupplier?: boolean; canBranch?: boolean; canDeclarer?: boolean; canCustomer?: boolean;
  // Deep-link support (2026-09-15 redesign, §19 drill-down) — lets a "View" button elsewhere in
  // the Reports Center (e.g. the Management dashboard's Faraj General Report rows) open this
  // workspace pre-set to the relevant statement type, instead of always landing on the default.
  // Falls back to the same "first permission the viewer has" rule as before when omitted or when
  // the viewer can't actually access the requested kind.
  initialKind?: ReportKind;
  // 2026-09-14 "simplify report summary tables" — a simplified summary row's own "View" link
  // (e.g. outstanding-balance's Supplier row) now deep-links straight to THAT ONE entity's
  // statement, not just the right kind — set together with initialKind. Ignored (falls back to
  // "all") if it doesn't match any id in the relevant `entities` list.
  initialEntityId?: string;
  // Auto-runs generate() once on mount when both initialKind and initialEntityId are set and
  // valid, so a "View" click lands straight on the finished statement instead of one more click
  // — mirrors ReportWorkspaceClient's own autoGenerate prop exactly (same reasoning, same
  // "fires once, never re-fires on the user's own later interaction" ref guard).
  autoGenerate?: boolean;
  // Branch Manager (2026-10-01): the statement is pinned to the ONE entity the page resolved
  // server-side (initialKind + initialEntityId) — the type toggle and the entity picker are not
  // rendered, so the viewer cannot pick another entity; the server actions re-check access anyway.
  lockEntity?: boolean;
}) {
  const fallbackKind: ReportKind = canSupplier ? "supplier" : canBranch ? "branch" : canDeclarer ? "declarer" : "customer";
  const requestedAllowed = initialKind === "supplier" ? canSupplier : initialKind === "branch" ? canBranch : initialKind === "declarer" ? canDeclarer : initialKind === "customer" ? canCustomer : false;
  const [kind, setKind] = useState<ReportKind>(requestedAllowed && initialKind ? initialKind : fallbackKind);
  const initialEntities = requestedAllowed && initialKind === "supplier" ? suppliers : requestedAllowed && initialKind === "branch" ? branches : requestedAllowed && initialKind === "declarer" ? declarers : requestedAllowed && initialKind === "customer" ? customers : [];
  const initialEntityValid = !!initialEntityId && initialEntities.some((e) => e.id === initialEntityId);
  const [entityMode, setEntityMode] = useState<"all" | "one">(initialEntityValid ? "one" : "all");
  const [entityId, setEntityId] = useState(initialEntityValid ? initialEntityId! : "");
  const [preset, setPreset] = useState<DateRangePreset>("month");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  // A statement is always entirely one currency — there is no "Both Currencies" mixed table.
  const [currency, setCurrency] = useState<"CDF" | "USD">("CDF");
  // Detailed vs Summary is a pure presentation choice over the SAME generated data (the rows carry
  // their own transaction ids — lib/statementSummary.ts), so switching it never refetches and never
  // touches the entity/date/currency filters; it also travels with the PDF/Excel/CSV export request.
  const [view, setView] = useState<StatementView>("detailed");
  const [result, setResult] = useState<Result | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const entities = kind === "supplier" ? suppliers : kind === "branch" ? branches : kind === "declarer" ? declarers : customers;
  const entityLabel = kind === "supplier" ? "Supplier" : kind === "branch" ? "Branch" : kind === "declarer" ? "Declarer" : "Customer";
  const allLabel = kind === "supplier" ? "All Suppliers" : kind === "branch" ? "All Branches" : kind === "declarer" ? "All Declarers" : "All Customers";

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
      } else if (kind === "branch") {
        const res = await getBranchStatementAction({ branchId: entityId || undefined, preset, customFrom, customTo, currency });
        if ("error" in res) { setError(res.error); setResult(null); return; }
        setResult({ kind: "branch", data: res, usedFilters });
      } else if (kind === "declarer") {
        const res = await getDeclarerStatementAction({ declarerId: entityId || undefined, preset, customFrom, customTo, currency });
        if ("error" in res) { setError(res.error); setResult(null); return; }
        setResult({ kind: "declarer", data: res, usedFilters });
      } else {
        const res = await getCustomerStatementAction({ customerId: entityId || undefined, preset, customFrom, customTo, currency });
        if ("error" in res) { setError(res.error); setResult(null); return; }
        setResult({ kind: "customer", data: res, usedFilters });
      }
    } catch {
      setError("Could not generate the statement. Please try again.");
    } finally {
      setLoading(false);
    }
  }

  // Fires exactly once, only when arriving via a simplified summary table's "View" link with a
  // genuinely valid pre-selected entity (see the autoGenerate/initialEntityId props' own
  // comments) — a ref guard, same pattern as ReportWorkspaceClient's own autoGenerate effect, so
  // this can never re-fire on the user's own later kind/entity/date changes within this visit.
  const autoFired = useRef(false);
  useEffect(() => {
    if (!autoGenerate || !initialEntityValid || autoFired.current) return;
    autoFired.current = true;
    generate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const periodLabel = result
    ? preset === "custom" && customFrom && customTo
      ? `${fmtDate(customFrom)} – ${fmtDate(customTo)}`
      : `${fmtDate(result.data.from)} – ${fmtDate(new Date(result.data.to.getTime() - 86400000))}`
    : "";

  const ledgerEntities: LedgerEntity[] | null = result
    ? result.kind === "supplier"
      ? result.data.suppliers.map((s) => ({ id: s.supplier.id, name: s.supplier.name, statements: s.statements }))
      : result.kind === "branch"
        ? result.data.branches.map((b) => ({ id: b.branch.id, name: b.branch.name, statements: b.statements }))
        : result.kind === "declarer"
          ? result.data.declarers.map((d) => ({ id: d.declarer.id, name: d.declarer.name, statements: d.statements }))
          : result.data.customers.map((c) => ({ id: c.customer.id, name: c.customer.name, statements: c.statements }))
    : null;

  return (
    <>
      <div className="card statement-workspace no-print" style={{ marginBottom: 18 }}>
        <div className="card-head" style={{ padding: "14px 16px 10px" }}>
          <div><h3 style={{ fontSize: 15 }}>Reports</h3><div className="sub">Business financial statements</div></div>
          <Link href="/reports/statement-history" className="btn" style={{ marginLeft: "auto" }}><Icon name="history" size={14} className="ico" />Saved Statements</Link>
        </div>
        <div className="statement-filters">
          {!lockEntity && <div className="statement-type-toggle">
            {canSupplier && <button type="button" className={`rank-filter-btn ${kind === "supplier" ? "active" : ""}`} onClick={() => changeKind("supplier")}><Icon name="truck" size={14} className="ico" />Supplier Statement</button>}
            {canBranch && <button type="button" className={`rank-filter-btn ${kind === "branch" ? "active" : ""}`} onClick={() => changeKind("branch")}><Icon name="building" size={14} className="ico" />Branch Statement</button>}
            {canDeclarer && <button type="button" className={`rank-filter-btn ${kind === "declarer" ? "active" : ""}`} onClick={() => changeKind("declarer")}><Icon name="file" size={14} className="ico" />Declarer Statement</button>}
            {canCustomer && <button type="button" className={`rank-filter-btn ${kind === "customer" ? "active" : ""}`} onClick={() => changeKind("customer")}><Icon name="users" size={14} className="ico" />Customer Statement</button>}
          </div>}

          {!lockEntity && <div className="statement-field">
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
          </div>}

          <div className="statement-field" data-field="date">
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

          <div className="statement-field" data-field="currency">
            <span>Currency</span>
            <div className="statement-pill-row">
              {(["CDF", "USD"] as const).map((c) => (
                <button key={c} type="button" className={`rank-filter-btn ${currency === c ? "active" : ""}`} onClick={() => setCurrency(c)}>{c} Statement</button>
              ))}
            </div>
          </div>

          <div className="statement-field" data-field="view">
            <span>Statement View</span>
            <div className="statement-pill-row" role="group" aria-label="Statement view">
              {STATEMENT_VIEWS.map((v) => (
                <button key={v} type="button" aria-pressed={view === v} className={`rank-filter-btn ${view === v ? "active" : ""}`} onClick={() => setView(v)}>{STATEMENT_VIEW_LABEL[v]}</button>
              ))}
            </div>
          </div>

          {error && <p style={{ color: "var(--crit)", fontSize: 12.5, margin: 0 }}>{error}</p>}

          <button type="button" className="btn btn-primary statement-generate" disabled={loading} onClick={generate}>
            {loading ? "Generating…" : <><Icon name="report" size={15} className="ico" />Generate {entityLabel} Statement</>}
          </button>
        </div>
      </div>

      {result && ledgerEntities && (
        <StatementLedger
          kind={result.kind}
          entities={ledgerEntities}
          companyName={companyName} companyLogo={companyLogo}
          periodLabel={periodLabel} generatedAt={result.data.generatedAt} tz={tz}
          usedFilters={{ ...result.usedFilters, view }}
        />
      )}
    </>
  );
}
