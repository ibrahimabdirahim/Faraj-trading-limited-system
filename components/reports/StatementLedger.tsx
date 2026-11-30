import type { CSSProperties } from "react";
import UnitValueEquivalent from "@/components/shared/UnitValueEquivalent";
import Icon from "@/components/shared/Icon";
import StatementHeader from "./StatementHeader";
import StatementExportButtons from "./StatementExportButtons";
import { buildCrossCurrencyLedgerRows, statementCurrencyLine, type LedgerRow } from "@/lib/statementExportRows";
import { applyStatementViewToStatements, normalizeStatementView, STATEMENT_VIEW_LABEL } from "@/lib/statementSummary";
import { money } from "@/lib/format";
import { PREVIOUS_CONVENTION_NOTICE } from "@/lib/balanceConvention";
import type { CurrencyStatement } from "@/lib/statementReport";
import type { UsedFilters } from "./StatementWorkspace";

export type LedgerEntity = { id: string; name: string; statements: CurrencyStatement[] };

// Outstanding-balance meaning caption (2026-09-15 redesign, §9) — PURE presentation over the
// closing balance's own already-computed sign; never re-derives or re-signs the number itself.
// Wording mirrors each entity's own established convention elsewhere in the app (e.g.
// DeclarerDetailModal's own outstandingCaption for Declarer; foldOpeningBalance's own comment for
// Supplier's negative="we owe" rule).
//
// Branch/Customer: the canonical signed balance — POSITIVE = the branch/customer owes Faraj,
// NEGATIVE = Faraj owes them (lib/accountSigns.ts) — the same sign the lists and reports show.
function outstandingCaption(kind: "supplier" | "branch" | "declarer" | "customer", closingValue: number): string {
  if (closingValue === 0) return "Settled";
  const negative = closingValue < 0;
  if (kind === "branch") return negative ? "Faraj Owes Branch" : "Branch Owes Faraj";
  if (kind === "customer") return negative ? "Faraj Owes Customer" : "Customer Owes Faraj";
  if (kind === "supplier") return negative ? "We Owe Supplier" : "Supplier Credit / Supplier Owes Us";
  // declarer
  return negative ? "Declarer Owes Us" : "We Owe Declarer";
}

// Statement summary cards (2026-09-15 redesign, §8) — shown only for a single selected entity
// (matches the redesign's own examples, all single-entity), reading fields that are ALREADY
// computed by the statement builder (lib/statementReport.ts's CurrencyStatement) — never a new
// calculation. "All Entities" mode already gets an equivalent opening-balance-per-entity
// breakdown from the ledger's own per-entity separator rows (§11), so it isn't duplicated here.
function StatementSummaryCards({ kind, statement, previousConvention }: { kind: "supplier" | "branch" | "declarer" | "customer"; statement: CurrencyStatement; previousConvention?: boolean }) {
  const cur = statement.currency;
  const cards: { label: string; value: number; caption?: string }[] =
    kind === "branch"
      ? [
          { label: "Opening Balance", value: statement.openingBalance },
          // 2026-09-19 "make Branch Goods Settlement match Supplier Goods Settlement" — a Goods
          // Settlement is now `kind: "settlement"` (lib/statementReport.ts), same as Supplier's
          // own, so its real credit lands in totalSettlements; combining it with totalPayments
          // here mirrors Supplier's own "Total Payments" card below exactly (totalPayments +
          // totalSettlements) — cash and goods settlements both reduce what the branch owes, so
          // both belong in the same total, never a separate/omitted figure.
          { label: "Payments Received", value: statement.totalPayments + statement.totalSettlements },
          { label: "Goods Dispatched", value: statement.totalGoods },
          { label: "Closing Balance", value: statement.closingBalance, caption: previousConvention ? "As issued (previous convention)" : outstandingCaption(kind, statement.closingBalance) },
        ]
      : kind === "customer"
        ? [
            { label: "Sales", value: statement.totalGoods },
            { label: "Payments", value: statement.totalPayments },
            { label: "Outstanding", value: statement.closingBalance, caption: previousConvention ? "As issued (previous convention)" : outstandingCaption(kind, statement.closingBalance) },
          ]
        : kind === "declarer"
          ? [
              // Same card order and set as the Supplier Statement (2026-11-29).
              { label: "Outstanding", value: statement.closingBalance, caption: previousConvention ? "As issued (previous convention)" : outstandingCaption(kind, statement.closingBalance) },
              { label: "Declaration Charges", value: statement.totalGoods },
              { label: "Total Payments", value: statement.totalPayments },
              { label: "Opening Balance", value: statement.openingBalance },
            ]
          : [
              { label: "Outstanding", value: statement.closingBalance, caption: previousConvention ? "As issued (previous convention)" : outstandingCaption(kind, statement.closingBalance) },
              { label: "Total Purchases", value: statement.totalGoods },
              { label: "Total Payments", value: statement.totalPayments + statement.totalSettlements },
              // Only when the supplier actually handed cash to Faraj — otherwise the cards are unchanged.
              ...(statement.totalCashReceived > 0 ? [{ label: "Cash Received", value: statement.totalCashReceived }] : []),
              { label: "Opening Balance", value: statement.openingBalance },
            ];
  return (
    <div className="report-kpi-grid" style={{ margin: "14px 18px 0" }}>
      {cards.map((c) => (
        <div key={c.label} className="report-kpi-card">
          <div>
            <div className="report-kpi-label">{c.label.toUpperCase()}</div>
            <div className="report-kpi-value" style={{ color: c.value < 0 ? "var(--crit)" : undefined }}>{money(c.value, cur)}</div>
            {c.caption && <div className="report-kpi-sub">{c.caption}</div>}
          </div>
        </div>
      ))}
    </div>
  );
}

// Declarer ledger widths (px). `base` fits each column title on one line; a column grows only when a value in it is longer. Description takes what is left.
// The same column positions as every statement; position 7 (Original Amount) is not shown on a Declarer Statement, so it takes no width.
const DECLARER_BASE_WIDTHS: (number | null)[] = [100, 104, null, 60, 196, 120, 110, 0, 70, 112, 124];
const DECLARER_DESCRIPTION_FLOOR = 160; // fits "DESCRIPTION / GOODS" on one line
function declarerColumnWidths(rows: LedgerRow[]): { widths: (number | null)[]; minWidth: number } {
  const longest = DECLARER_BASE_WIDTHS.map(() => 0);
  const see = (i: number, text: string) => { longest[i] = Math.max(longest[i], text.length); };
  for (const r of rows) {
    if (r.kind === "data") [r.date, r.reference, "", r.qty, r.unitValue, r.debit, r.credit, "", r.rate, r.equivalent, r.balance].forEach((t, i) => see(i, t));
    else if (r.kind === "totals") { see(3, r.totalQty); r.byCurrency.forEach((c) => { see(5, c.totalDebit); see(6, c.totalCredit); }); }
    else if (r.kind === "closing") r.byCurrency.forEach((c) => see(10, c.closing));
  }
  // ~7.2px per character at the table's 13px bold figures, plus the cell padding. Date, Qty and Rate always fit their base width.
  const widths = DECLARER_BASE_WIDTHS.map((base, i) => (base === null ? null : base === 0 ? 0 : i === 0 || i === 3 || i === 8 ? base : Math.max(base, Math.ceil(longest[i] * 7.2) + 30)));
  return { widths, minWidth: widths.reduce<number>((a, v) => a + (v ?? 0), 0) + DECLARER_DESCRIPTION_FLOOR };
}

// One continuous professional accounting ledger table, rows built by lib/statementExportRows.ts
// so this component, the PDF, and the Excel export can never disagree about what a row looks
// like. A statement is always entirely ONE currency (no more mixed "Both Currencies" table) —
// see buildCrossCurrencyLedgerRows: the selected currency's own opening/running/closing balance
// is exactly foldOpeningBalance's/foldBranchGoodsBalance's untouched native fold, and the OTHER
// currency's transactions (if any) appear as extra reference rows converted via their own stored
// exchange rate, never affecting this statement's balance. Single-entity selection renders
// through this exact same component (just one entry in `entities`), so all four modes (All
// Suppliers/One Supplier/All Branches/One Branch) look and behave identically.
function LedgerTable({ rows, entityLabel }: { rows: LedgerRow[]; entityLabel: string }) {
  // Declarer Statement only (2026-11-29): its own column widths, grown to the longest value shown so a very large amount or a long reference never
  // spills into the next column. Every other statement keeps the fixed widths below, untouched.
  const declarer = entityLabel === "Declarer" ? declarerColumnWidths(rows) : null;
  const w = (i: number, standard: number) => ({ width: declarer ? declarer.widths[i] ?? undefined : standard });
  return (
    <div className={declarer ? "statement-ledger-section statement-ledger-declarer" : "statement-ledger-section"} style={declarer ? ({ "--declarer-ledger-min": `${declarer.minWidth}px` } as CSSProperties) : undefined}>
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
            <col style={w(0, 100)} />
            <col style={w(1, 110)} />
            <col />
            <col style={w(3, 60)} />
            <col style={w(4, 110)} />
            <col style={w(5, 130)} />
            <col style={w(6, 130)} />
            {!declarer && <col style={w(7, 140)} />}
            <col style={w(8, 80)} />
            <col style={w(9, 150)} />
            <col style={w(10, 140)} />
          </colgroup>
          <thead>
            <tr><th>Date</th><th>Reference</th><th>Description / Goods</th><th>Qty</th><th>{entityLabel === "Declarer" ? "Declaration Value / Unit" : "Unit Value"}</th><th>Debit</th><th>Credit</th>{!declarer && <th>Original Amount</th>}<th>Rate</th><th>Equivalent</th><th>Balance</th></tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              if (r.kind === "separator") return (
                <tr key={i} className="statement-ledger-separator">
                  <td colSpan={declarer ? 10 : 11}>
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
                  {!declarer && <td></td>}
                  <td></td>
                  <td></td>
                  <td></td>
                </tr>
              );
              if (r.kind === "closing") return (
                <tr key={i} className="statement-ledger-closing">
                  <td colSpan={declarer ? 9 : 10}>CLOSING BALANCE</td>
                  <td className="num">
                    {r.byCurrency.map((c, ci) => (
                      <div key={ci} className="statement-currency-line" style={{ color: c.closingNegative ? "var(--crit)" : undefined }}>
                        {r.byCurrency.length > 1 && <span className="statement-currency-tag">{c.currency}</span>}
                        {/* Every entity — Customer included (2026-09-21) — shows the canonical
                            signed balance as-is; no display-only sign transformation. */}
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
                  {/* Equivalent at this TRANSACTION's own stored rate (the Rate column beside it) — never
                      today's; nothing renders for a row with no rate or no unit value. */}
                  <td className="num">{r.unitValue}{r.unitValueValue != null && !r.noUnitEquivalent && <UnitValueEquivalent amount={r.unitValueValue} currency={r.currency} rate={r.rateValue} />}</td>
                  <td className="num">{r.debit}</td>
                  <td className="num">{r.credit}</td>
                  {/* The transaction exactly as recorded — its own currency and amount (a USD purchase read in the CDF statement still says $500). Not on a Declarer Statement (2026-11-30). */}
                  {!declarer && <td className="num">{r.original}</td>}
                  <td className="num">{r.rate}</td>
                  <td className="num">{r.equivalent}</td>
                  <td className="num" style={{ fontWeight: 700, color: r.balanceNegative ? "var(--crit)" : undefined }}>
                    {r.balance}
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
  kind, entities, companyName, companyLogo, periodLabel, generatedAt, tz, usedFilters, savedStatementId, previousConvention,
}: {
  kind: "supplier" | "branch" | "declarer" | "customer";
  entities: LedgerEntity[];
  companyName: string; companyLogo: string; periodLabel: string; generatedAt: Date; tz: string;
  usedFilters: UsedFilters;
  savedStatementId?: string;
  // A saved document issued before the balance convention changed (lib/balanceConvention.ts): its
  // figures are shown exactly as issued, so today's "owes" captions and meaning note — which would
  // describe the OPPOSITE sign — are replaced by a historical notice. Never set for a live statement.
  previousConvention?: boolean;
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
  // Detailed (default, and what every saved/legacy document is) or Summary — a pure presentation
  // projection of the same statements (lib/statementSummary.ts); the closing balance is identical.
  const view = normalizeStatementView(usedFilters.view);
  const viewEntities = entities.map((e) => ({ ...e, statements: applyStatementViewToStatements(e.statements, view) }));

  const hasAnyData = entities.length > 0;

  return (
    <div className="card statement-doc">
      <StatementHeader
        companyName={companyName} companyLogo={companyLogo} reportType={reportType} entityLine={entityLine}
        periodLabel={periodLabel} currencyLine={statementCurrencyLine(currency)} viewLine={STATEMENT_VIEW_LABEL[view]}
        generatedAt={generatedAt} tz={tz}
      />

      {!hasAnyData ? (
        <div className="empty" style={{ padding: "28px 20px" }}><Icon name="report" className="ico" size={28} stroke={1.5} /><div>No {entityLabelPlural.toLowerCase()} to show.</div></div>
      ) : (
        <>
          {isSingle && entities.length === 1 && (() => {
            const statement = entities[0].statements.find((s) => s.currency === currency);
            // A single entity that genuinely has zero rows in the SELECTED currency still gets a
            // real, zeroed statement object from the builder (selectStatements guarantees the
            // requested currency always appears — see lib/statementReport.ts) — never a missing
            // section, matching §12's "still maintain the same statement structure" rule.
            return statement ? <StatementSummaryCards kind={kind} statement={statement} previousConvention={previousConvention} /> : null;
          })()}
          <LedgerTable
            rows={buildCrossCurrencyLedgerRows(viewEntities.map((e) => ({ name: e.name, statements: e.statements })), currency)}
            entityLabel={entityLabel}
          />
          {(() => {
            const noTxn = entities.every((e) => (e.statements.find((s) => s.currency === currency)?.rows.length ?? 0) === 0);
            return noTxn ? <div style={{ padding: "10px 18px", fontSize: 12.5, color: "var(--muted)" }}>No transactions for the selected period.</div> : null;
          })()}
          <div className="notice" style={{ margin: "14px 18px 0", background: "var(--surface-2)", borderColor: "var(--border)" }}>
            <Icon name="info" className="ico" size={16} />
            <div>
              <b>{previousConvention ? "Historical document:" : "Balance meaning:"}</b>{" "}
              {previousConvention ? PREVIOUS_CONVENTION_NOTICE : kind === "branch" || kind === "customer"
                ? `Positive balance = the ${kind} owes Faraj. Negative balance = Faraj owes the ${kind} (a credit or overpayment).`
                : "Negative balance = amount owed according to this account's established accounting direction. Positive balance = credit, or amount owed in the opposite direction."}
            </div>
          </div>
        </>
      )}

      <StatementExportButtons kind={kind} usedFilters={usedFilters} savedStatementId={savedStatementId} />
    </div>
  );
}
