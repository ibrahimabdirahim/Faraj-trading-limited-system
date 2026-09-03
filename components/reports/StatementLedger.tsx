"use client";
import Icon from "@/components/shared/Icon";
import StatementHeader from "./StatementHeader";
import StatementExportButtons from "./StatementExportButtons";
import { buildLedgerRows, buildSummaryRow } from "@/lib/statementExportRows";
import type { CurrencyStatement } from "@/lib/statementReport";
import type { UsedFilters } from "./StatementWorkspace";

export type LedgerEntity = { id: string; name: string; statements: CurrencyStatement[] };

// One continuous professional accounting ledger — every supplier/branch (or just the one
// selected) in the SAME table, grouped by a bold separator row per entity, each entity's own
// independent running balance AND its own Total Debit/Total Credit/Closing Balance block
// (never combined with another entity's figures — see lib/statementExportRows.ts). Replaces the
// old per-entity StatementDocument cards — there is exactly one table per currency section on
// this page, never a card per entity, and single-entity selection renders through this exact
// same component (just one entry in `entities`), so all four modes (All Suppliers/One Supplier/
// All Branches/One Branch) look and behave identically.
export default function StatementLedger({
  kind, entities, companyName, companyLogo, periodLabel, generatedAt, currencyFilter, usedFilters, savedStatementId,
}: {
  kind: "supplier" | "branch";
  entities: LedgerEntity[];
  companyName: string; companyLogo: string; periodLabel: string; generatedAt: Date;
  currencyFilter: "both" | "CDF" | "USD";
  usedFilters: UsedFilters;
  savedStatementId?: string;
}) {
  const entityLabel = kind === "supplier" ? "Supplier" : "Branch";
  const entityLabelPlural = kind === "supplier" ? "Suppliers" : "Branches";
  const reportType = `${entityLabel} Statement`;
  const isSingle = !!usedFilters.entityId;
  const entityLine = isSingle
    ? `${entityLabel}: ${entities[0]?.name ?? "—"}`
    : `${entityLabel} Statements — All ${entityLabelPlural}`;

  const currencies: ("CDF" | "USD")[] = currencyFilter === "both" ? ["CDF", "USD"] : [currencyFilter];

  const sections = currencies
    .map((currency) => ({
      currency,
      entries: entities
        .map((e) => ({ name: e.name, statement: e.statements.find((s) => s.currency === currency) }))
        .filter((e): e is { name: string; statement: CurrencyStatement } => !!e.statement),
    }))
    .filter((s) => s.entries.length > 0);

  const hasAnyData = sections.length > 0;
  const summaryRows = sections.flatMap(({ entries }) => entries.map((e) => buildSummaryRow(e.name, e.statement)));

  return (
    <div className="card statement-doc">
      <StatementHeader
        companyName={companyName} companyLogo={companyLogo} reportType={reportType} entityLine={entityLine}
        periodLabel={periodLabel} currencyLabel={currencyFilter !== "both" ? currencyFilter : undefined}
        generatedAt={generatedAt}
      />

      {!hasAnyData ? (
        <div className="empty" style={{ padding: "28px 20px" }}><Icon name="report" className="ico" size={28} stroke={1.5} /><div>No {entityLabelPlural.toLowerCase()} to show.</div></div>
      ) : (
        sections.map(({ currency, entries }) => {
          const rows = buildLedgerRows(entries);
          return (
            <div key={currency} className="statement-ledger-section">
              {currencyFilter === "both" && <div className="statement-currency-heading">{currency} Statement</div>}
              <div className="table-wrap">
                <table className="statement-ledger-table">
                  <thead>
                    <tr><th>Date</th><th>Reference</th><th>Description / Goods</th><th>Qty</th><th>Unit Value</th><th>Debit</th><th>Credit</th><th>Rate</th><th>Equivalent</th><th>Balance</th></tr>
                  </thead>
                  <tbody>
                    {rows.map((r, i) => {
                      if (r.kind === "separator") return (
                        <tr key={i} className="statement-ledger-separator">
                          <td colSpan={10}>
                            <span>{entityLabel.toUpperCase()}: {r.entityName.toUpperCase()}</span>
                            <span className="statement-ledger-separator-opening">{r.openingLabel}</span>
                          </td>
                        </tr>
                      );
                      if (r.kind === "totals") return (
                        <tr key={i} className="statement-ledger-totals">
                          <td colSpan={3}>TOTAL</td>
                          <td className="num">{r.totalQty}</td>
                          <td></td>
                          <td className="num">{r.totalDebit}</td>
                          <td className="num">{r.totalCredit}</td>
                          <td></td>
                          <td></td>
                          <td></td>
                        </tr>
                      );
                      if (r.kind === "closing") return (
                        <tr key={i} className="statement-ledger-closing">
                          <td colSpan={9}>CLOSING BALANCE</td>
                          <td className="num" style={{ color: r.closingNegative ? "var(--crit)" : undefined }}>{r.closing}</td>
                        </tr>
                      );
                      if (r.kind === "goodsSummaryHeader") return (
                        <tr key={i} className="statement-ledger-goods-summary-head">
                          <td colSpan={10}>GOODS SUMMARY</td>
                        </tr>
                      );
                      if (r.kind === "goodsSummaryRow") return (
                        <tr key={i} className="statement-ledger-goods-summary-row">
                          <td colSpan={3}>{r.productName}</td>
                          <td className="num">{r.qty}</td>
                          <td colSpan={6}></td>
                        </tr>
                      );
                      return (
                        <tr key={i}>
                          <td>{r.date}</td>
                          <td>{r.reference}</td>
                          <td>{r.description}</td>
                          <td className="num">{r.qty}</td>
                          <td className="num">{r.unitValue}</td>
                          <td className="num">{r.debit}</td>
                          <td className="num">{r.credit}</td>
                          <td className="num">{r.rate}</td>
                          <td className="num">{r.equivalent}</td>
                          <td className="num" style={{ fontWeight: 700, color: r.balanceNegative ? "var(--crit)" : undefined }}>{r.balance}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })
      )}

      {hasAnyData && summaryRows.length > 1 && (
        <div className="statement-summary">
          <div className="statement-section-title">{entityLabel} Summary</div>
          <div className="table-wrap">
            <table className="statement-ledger-table">
              <thead>
                <tr><th>{entityLabel}</th><th>Currency</th><th>Opening Balance</th><th>Total Debit</th><th>Total Credit</th><th>Closing Balance</th></tr>
              </thead>
              <tbody>
                {summaryRows.map((s, i) => (
                  <tr key={i}>
                    <td className="t-name">{s.entityName}</td>
                    <td>{s.currency}</td>
                    <td className="num" style={{ color: s.openingNegative ? "var(--crit)" : undefined }}>{s.opening}</td>
                    <td className="num">{s.debit}</td>
                    <td className="num">{s.credit}</td>
                    <td className="num" style={{ fontWeight: 700, color: s.closingNegative ? "var(--crit)" : undefined }}>{s.closing}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <StatementExportButtons kind={kind} usedFilters={usedFilters} savedStatementId={savedStatementId} />
    </div>
  );
}
