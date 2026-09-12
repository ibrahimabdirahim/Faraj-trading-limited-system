"use client";
import Icon from "@/components/shared/Icon";
import StatementHeader from "./StatementHeader";
import StatementExportButtons from "./StatementExportButtons";
import { buildCrossCurrencyLedgerRows, statementCurrencyLine, type LedgerRow } from "@/lib/statementExportRows";
import { money } from "@/lib/format";
import type { CurrencyStatement } from "@/lib/statementReport";
import type { UsedFilters } from "./StatementWorkspace";

export type LedgerEntity = { id: string; name: string; statements: CurrencyStatement[] };

// One continuous professional accounting ledger table, rows built by lib/statementExportRows.ts
// so this component, the PDF, and the Excel export can never disagree about what a row looks
// like. A statement is always entirely ONE currency (no more mixed "Both Currencies" table) —
// see buildCrossCurrencyLedgerRows: the selected currency's own opening/running/closing balance
// is exactly foldOpeningBalance's/foldBranchGoodsBalance's untouched native fold, and the OTHER
// currency's transactions (if any) appear as extra reference rows converted via their own stored
// exchange rate, never affecting this statement's balance. Single-entity selection renders
// through this exact same component (just one entry in `entities`), so all four modes (All
// Suppliers/One Supplier/All Branches/One Branch) look and behave identically.
function LedgerTable({ rows, entityLabel, isCustomer }: { rows: LedgerRow[]; entityLabel: string; isCustomer: boolean }) {
  return (
    <div className="statement-ledger-section">
      <div className="table-wrap">
        <table className="statement-ledger-table">
          {/* Fixed per-column minimum widths (paired with table-layout:fixed in globals.css) so a
              genuinely wide value — a large Debit/Credit/Balance, a long Equivalent like
              "CDF 741,000,000" — always has room to render on one line instead of wrapping/
              cramping illegibly. Description/Goods is the one column with no explicit width, so
              it absorbs whatever space is left over on a wide screen instead of everything being
              stretched evenly; on a narrow one, the table's own min-width (globals.css) keeps
              every column at its floor and the section's own overflow-x:auto (.table-wrap) takes
              over instead of squeezing anything below readable. */}
          <colgroup>
            <col style={{ width: 100 }} />
            <col style={{ width: 110 }} />
            <col />
            <col style={{ width: 60 }} />
            <col style={{ width: 110 }} />
            <col style={{ width: 130 }} />
            <col style={{ width: 130 }} />
            <col style={{ width: 80 }} />
            <col style={{ width: 150 }} />
            <col style={{ width: 140 }} />
          </colgroup>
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
                        {/* Customer-facing positive display (2026-09-14 "customer statement balance
                            must display positive") — the internal sign (negative = customer owes
                            us, per foldCustomerBalance's own "opening - sales + payments"
                            convention, completely UNCHANGED here) still drives the red/critical
                            color, but the number itself is always shown as a positive magnitude.
                            Supplier/Branch/Declarer keep their own existing signed display exactly
                            as before. */}
                        <span>{isCustomer ? money(Math.abs(c.closingValue), c.currency) : c.closing}</span>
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
                  <td className="num" style={{ fontWeight: 700, color: r.balanceNegative ? "var(--crit)" : undefined }}>
                    {isCustomer && r.balanceValue !== null ? money(Math.abs(r.balanceValue), r.currency) : r.balance}
                  </td>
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
  kind: "supplier" | "branch" | "declarer" | "customer";
  entities: LedgerEntity[];
  companyName: string; companyLogo: string; periodLabel: string; generatedAt: Date;
  usedFilters: UsedFilters;
  savedStatementId?: string;
}) {
  const entityLabel = kind === "supplier" ? "Supplier" : kind === "branch" ? "Branch" : kind === "declarer" ? "Declarer" : "Customer";
  const entityLabelPlural = kind === "supplier" ? "Suppliers" : kind === "branch" ? "Branches" : kind === "declarer" ? "Declarers" : "Customers";
  const reportType = `${entityLabel} Statement`;
  const isSingle = !!usedFilters.entityId;
  const entityLine = isSingle
    ? `${entityLabel}: ${entities[0]?.name ?? "—"}`
    : `${entityLabel} Statements — All ${entityLabelPlural}`;

  // A legacy saved statement from before "Both Currencies" was removed may still have
  // currency: undefined stored in its filters — fall back to CDF rather than fail to render it.
  // Every LIVE generation from StatementWorkspace.tsx now always sets a definite value.
  const currency = usedFilters.currency ?? "CDF";

  const hasAnyData = entities.length > 0;

  return (
    <div className="card statement-doc">
      <StatementHeader
        companyName={companyName} companyLogo={companyLogo} reportType={reportType} entityLine={entityLine}
        periodLabel={periodLabel} currencyLine={statementCurrencyLine(currency)}
        generatedAt={generatedAt}
      />

      {!hasAnyData ? (
        <div className="empty" style={{ padding: "28px 20px" }}><Icon name="report" className="ico" size={28} stroke={1.5} /><div>No {entityLabelPlural.toLowerCase()} to show.</div></div>
      ) : (
        <LedgerTable
          rows={buildCrossCurrencyLedgerRows(entities.map((e) => ({ name: e.name, statements: e.statements })), currency)}
          entityLabel={entityLabel}
          isCustomer={kind === "customer"}
        />
      )}

      <StatementExportButtons kind={kind} usedFilters={usedFilters} savedStatementId={savedStatementId} />
    </div>
  );
}
