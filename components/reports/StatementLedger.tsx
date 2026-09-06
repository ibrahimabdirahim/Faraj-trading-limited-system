"use client";
import Icon from "@/components/shared/Icon";
import StatementHeader from "./StatementHeader";
import StatementExportButtons from "./StatementExportButtons";
import { buildLedgerRows, buildUnifiedLedgerRows, statementCurrencyLine, type LedgerRow } from "@/lib/statementExportRows";
import type { CurrencyStatement } from "@/lib/statementReport";
import type { UsedFilters } from "./StatementWorkspace";

export type LedgerEntity = { id: string; name: string; statements: CurrencyStatement[] };

// One continuous professional accounting ledger table, rows built by lib/statementExportRows.ts
// so this component, the PDF, and the Excel export can never disagree about what a row looks
// like. Currency = "Both" renders ONE unified table per entity (every CDF/USD transaction merged
// into one chronological ledger — see buildUnifiedLedgerRows); Currency = "CDF"/"USD" keeps the
// existing per-currency-section behavior (a currency's whole section only ever appears when it
// has real history, or when it's the one specifically requested — see selectStatements in
// lib/statementReport.ts). Single-entity selection renders through this exact same component
// (just one entry in `entities`), so all four modes (All Suppliers/One Supplier/All Branches/One
// Branch) look and behave identically.
function LedgerTable({ rows, entityLabel, heading }: { rows: LedgerRow[]; entityLabel: string; heading?: string }) {
  return (
    <div className="statement-ledger-section">
      {heading && <div className="statement-currency-heading">{heading}</div>}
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
                    <span className="statement-ledger-separator-opening" style={{ whiteSpace: "pre-line" }}>{r.openingLabel}</span>
                  </td>
                </tr>
              );
              if (r.kind === "totals") return (
                <tr key={i} className="statement-ledger-totals">
                  <td colSpan={3}>TOTAL</td>
                  <td className="num">{r.totalQty}</td>
                  <td></td>
                  <td className="num">
                    {r.byCurrency.map((c, ci) => (
                      <div key={ci} className="statement-currency-line">
                        {r.byCurrency.length > 1 && <span className="statement-currency-tag">{c.currency}</span>}
                        <span>{c.totalDebit}</span>
                      </div>
                    ))}
                  </td>
                  <td className="num">
                    {r.byCurrency.map((c, ci) => (
                      <div key={ci} className="statement-currency-line">
                        {r.byCurrency.length > 1 && <span className="statement-currency-tag">{c.currency}</span>}
                        <span>{c.totalCredit}</span>
                      </div>
                    ))}
                  </td>
                  <td></td>
                  <td></td>
                  <td></td>
                </tr>
              );
              if (r.kind === "closing") return (
                <tr key={i} className="statement-ledger-closing">
                  <td colSpan={9}>CLOSING BALANCE</td>
                  <td className="num">
                    {r.byCurrency.map((c, ci) => (
                      <div key={ci} className="statement-currency-line" style={{ color: c.closingNegative ? "var(--crit)" : undefined }}>
                        {r.byCurrency.length > 1 && <span className="statement-currency-tag">{c.currency}</span>}
                        <span>{c.closing}</span>
                      </div>
                    ))}
                  </td>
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
}

export default function StatementLedger({
  kind, entities, companyName, companyLogo, periodLabel, generatedAt, usedFilters, savedStatementId,
}: {
  kind: "supplier" | "branch";
  entities: LedgerEntity[];
  companyName: string; companyLogo: string; periodLabel: string; generatedAt: Date;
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

  // "Both" (no specific currency requested) means ONE unified, chronologically-merged table —
  // never a CDF table + a USD table. A specific currency filter keeps the existing sectioned
  // behavior below completely unchanged.
  const isUnified = usedFilters.currency === undefined;

  // Always consider both currencies as candidate sections — the currency filter (applied
  // upstream, see selectStatements in lib/statementReport.ts) only guarantees the requested
  // currency's statement exists on every entity, it never drops the OTHER currency's real
  // history. A section is only omitted here when literally no entity has a statement for it
  // (nothing to show). Used for the header's currency line in BOTH modes, and for the sectioned
  // table rendering when a specific currency was requested.
  const sections = (["CDF", "USD"] as const)
    .map((currency) => ({
      currency,
      entries: entities
        .map((e) => ({ name: e.name, statement: e.statements.find((s) => s.currency === currency) }))
        .filter((e): e is { name: string; statement: CurrencyStatement } => !!e.statement),
    }))
    .filter((s) => s.entries.length > 0);

  const hasAnyData = entities.length > 0;

  return (
    <div className="card statement-doc">
      <StatementHeader
        companyName={companyName} companyLogo={companyLogo} reportType={reportType} entityLine={entityLine}
        periodLabel={periodLabel} currencyLine={statementCurrencyLine(sections)}
        generatedAt={generatedAt}
      />

      {!hasAnyData ? (
        <div className="empty" style={{ padding: "28px 20px" }}><Icon name="report" className="ico" size={28} stroke={1.5} /><div>No {entityLabelPlural.toLowerCase()} to show.</div></div>
      ) : isUnified ? (
        <LedgerTable
          rows={buildUnifiedLedgerRows(entities.map((e) => ({ name: e.name, statements: e.statements })))}
          entityLabel={entityLabel}
        />
      ) : (
        sections.map(({ currency, entries }) => (
          <LedgerTable
            key={currency}
            rows={buildLedgerRows(entries)}
            entityLabel={entityLabel}
            heading={sections.length > 1 ? `${currency} Statement` : undefined}
          />
        ))
      )}

      <StatementExportButtons kind={kind} usedFilters={usedFilters} savedStatementId={savedStatementId} />
    </div>
  );
}
