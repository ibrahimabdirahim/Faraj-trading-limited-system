# Faraj OS — System Context (permanent engineering memory)

This is the living technical memory for Faraj Trading Limited System ("Faraj OS"), a real
production business system (dual-currency CDF/USD accounting + inventory), not a toy project.
It exists so any future engineering session — human or AI — can understand the whole system
before touching any one part of it, per the standing engineering constitution the project owner
established on 2026-09-16.

This document is updated after significant tasks: what was discovered, what changed, why, which
business rule was involved, which files were touched, what was tested, and what risk remains.
Specialized topics get their own doc (linked below) instead of being duplicated here — if this
file and a specialized doc ever disagree, the specialized doc wins for its topic and this file
should be corrected.

Related docs:
- [docs/DATE_TIME_ARCHITECTURE.md](DATE_TIME_ARCHITECTURE.md) — the full Business Date / System
  Timestamp / Business Date+Time architecture (Categories A/B/C), enforced at 3 levels (code,
  tests, CI).

## 1. Identity

Stack: Next.js (App Router) + React + TypeScript + Tailwind + Node.js + Prisma + PostgreSQL,
session-based auth, RBAC, Server Actions, deployed on Render at farajtradingltd.com. Repo:
`ibrahimabdirahim/Faraj-trading-limited-system`. Configured company timezone: `Africa/Lubumbashi`.

## 2. Core inventory flow

```
Supplier → Purchase → Goods Receipt → Declarer Stock (where applicable) → Declarer Dispatch
  → Central Stock → Branch Goods Dispatch → Branch Stock
```

Keep financial transactions, inventory movements, business dates, system timestamps, and audit
events conceptually separate — never mix them.

## 3. Canonical accounting formulas (verified against code 2026-09-16)

Never change these without explicit instruction. Each is implemented exactly once; every
report/dashboard/export must call the same function, never re-derive the number.

| Entity | Formula | Sign meaning | Canonical function |
|---|---|---|---|
| Branch Goods Outstanding | `opening − dispatched + paid` | negative = branch owes; positive = branch credit; zero = settled | `foldOpeningBalance`-equivalent in `lib/metrics.ts:1396` |
| Supplier Balance | `opening − purchased + paid + settled` | negative = we owe supplier; positive = supplier owes us | `foldOpeningBalance` (`lib/metrics.ts:963`), `getSupplierBalanceOnly` (`lib/metrics.ts:1068`) |
| Declarer Balance | `opening − fees + paid` | negative = Declarer owes us; positive = we owe Declarer | `foldDeclarerBalance`, `getDeclarerBalanceOnly` (`lib/declarers.ts:121`) |
| Customer Balance | `opening − sold + paid` | internal sign is canonical; UI may show absolute value with clear labeling, never change the underlying sign | `lib/customers.ts:63` |

A branch payment's effect on the canonical balance follows the balance's own sign — do not
replace this with an intuitive debit/credit assumption (e.g. balance `-10` + payment `-5` = `-15`;
balance `+10` − payment `5` = `+5`).

## 4. Dual currency

`USD Effect = USD Paid + (CDF Paid / Rate)`; `CDF Effect = CDF Paid + (USD Paid × Rate)`.
Historical transactions always use their own stored historical rate — never recompute with
today's rate. Use the existing currency settlement helpers (`lib/currencySettlement.ts` and
callers) rather than writing a new formula inline.

## 5. Inventory rules

- No stored/cached inventory balance — always computed live from movements (purchases, declarer
  dispatch, branch dispatch, stock adjustments). See `lib/distribution.ts`,
  `getWarehouseStockRowsForWarehouses`, `getBranchStockRowsForBranches`,
  `getDeclarerStockByDeclarer` (`lib/declarers.ts`).
- Product opening quantity is defined once at the product level.
- A `SupplierPurchase` linked to a `GoodsReceipt` (`goodsReceiptId`) defers to the receipt so
  stock is never double-counted.
- Central Stock is one canonical location (`getCentralBranch`) — never a user-facing picker among
  multiple warehouse-type branches.
- Dispatches may be recorded even when stock is technically unavailable — do not add
  stock-blocking unless explicitly asked.
- Non-declarer purchases value stock at the real purchase unit cost, not `Product.baseCost`,
  unless no purchase-level cost exists.

## 6. Reporting

General Report (`components/reports/ManagementDashboard.tsx` + `lib/managementSummary.ts`) is a
plain accounting worksheet: Suppliers / Branches / Customers / Central Stock / Declarer Stock /
Expenses / Cash, USD-only value column. No KPI cards, charts, or promotional sections belong
there. Every report reuses the same canonical calculation as its underlying module — never a
report-only formula.

## 7. Dashboard

Real data only, sourced through `lib/dashboardOverview.ts` (`getDashboardOverview`,
`getRecentActivityFeed`), itself composed from the same canonical functions as every other
module (`lib/metrics.ts`, `lib/customers.ts`, `lib/declarers.ts`, `lib/distribution.ts`). Layout:
KPI row → Cash Flow → Financial Position → Inventory Position → Top Performing Branches → Recent
Activity → compact footer. KPI row order (as of 2026-09-16): Cash Collected, Available Cash,
Total Expenses, Supplier Outstanding, Branch Outstanding, Total Stock Value. Independent fetches
stay parallelized (`Promise.all`); see `app/(app)/dashboard/page.tsx` (2026-09-19 — moved from
`app/(app)/page.tsx` so `/` could become the public marketing landing page; the login page moved
from `/login` to `/os` at the same time — see `proxy.ts`'s own `PUBLIC_PATHS`).

## 8. Declarer system

Declarers are first-class entities with their own balance (§3) and stock (`lib/declarers.ts`) —
two separate concepts, never merged into one number. `DeclarerDispatch` persists driver name,
phone, advance amount/currency, dispatch date, and arrival date. Stock validation does not block
a dispatch unless explicitly requested.

## 9. Date/Time — see docs/DATE_TIME_ARCHITECTURE.md for full detail

Three categories: Business Date (never timezone-converted, `lib/businessDate.ts`), System
Timestamp (always converted via configured company timezone, `lib/timezone.ts`), Business
Date+Time (`parseZonedDateTime`, explicit company timezone, never ambient process time). Never
`new Date(input.date + "T00:00:00")` or ambient-timezone parsing — enforced by ESLint
(`no-restricted-syntax`), `scripts/dateTimeAudit.ts`, and CI (`.github/workflows/ci.yml`, matrix
over `UTC`/`America/New_York`).

## 10. Auth & RBAC

Preserve password hashing (bcryptjs), session handling, rate limiting, lockout, secure/httpOnly/
sameSite cookies, idle timeout, and audit logging — never trade security for speed. Every
sensitive server action re-checks permission server-side (`requirePermission`, branch access
checks) regardless of what the UI hides; a UI-only permission check is never sufficient.

## 11. Deletion & audit

Deletion of an entity with financial/inventory history is never a hard cascade — either
password-confirmed permanent delete when genuinely safe (no dependents), or "mark inactive."
Protected financial history is never silently destroyed. Audit logging (`audit`/`auditChange` in
`app/actions.ts`) covers create/edit/approve/delete-or-void/auth events and must not be removed
as a performance optimization; audit timestamps follow the System Timestamp rules in §9.

## 12. Performance architecture

Discipline: **measure → identify bottleneck → fix → test → deploy → measure again.** Never
blindly blame Render, PostgreSQL, bcrypt, or the Dashboard without measurement.

Current instrumentation (`lib/perfMonitor.ts`, admin-only, in-memory, resets on restart, never
stores passwords/tokens/session values):
- `createPerfRecorder(category)` — detailed per-stage entries for `"login"` and `"layout"`
  (last 30 each).
- `withPerf(name, fn)` — generic wrapper recording rolling per-operation stats (avg/p95/max/
  calls/failures), keyed by an arbitrary operation name. Wired into representative server actions
  (`action:createCustomer`, `action:updateCustomer`, `action:deleteCustomer`,
  `action:createSupplier`, `action:approveGoodsReceipt`, `action:createSupplierPayment`,
  `action:approveSupplierPayment`, `action:createDeclarerDispatch`,
  `action:approveDeclarerDispatch`, `action:voidSupplierPurchase`,
  `action:createCompanyExpense`, `action:deleteCompanyExpense`,
  `action:generateReport:<slug>`) and page navigations (`navigation:dashboard`,
  `navigation:customers`, `navigation:branches`, `navigation:suppliers`, `navigation:finance`,
  `navigation:inventory`, `navigation:reports`, `navigation:settings`).
- `getPerfDiagnostics()` (`app/actions.ts`) / `PerfDiagnosticPanel`
  (`components/healthCheck/PerfDiagnosticPanel.tsx`, rendered on Settings → System Health Check)
  surface both the detailed login/layout entries and the Operation/Avg/P95/Max/Calls/Failures
  table. Real recorded samples only — shows "Insufficient production samples" rather than
  inventing numbers.

Completed performance work: authenticated-layout waterfall reduced to 2 parallel waves,
`checkTaskNotifications` made fire-and-forget + throttled to 60s,
`experimental.staleTimes.dynamic` configured, Finance/Dashboard/Settings page queries
parallelized (`Promise.all`), missing `loading.tsx` files added, `React.cache()` dedupes
`getCurrentUser`/`getEffectivePermissions`/`getBranchAccess`/`getDashboardOverview` per request.

Real measured DB primitives (probe run 2026-09-16, this exact database): `SELECT 1` ~0.3–0.5ms,
`User.findFirst` ~8.7–23.9ms, `bcrypt.compare` ~67.7–78.2ms (bcryptjs, cost 10),
`Session.findUnique` ~3.3–8.2ms, effective-permissions query ~2.6–7.0ms, full
`getDashboardOverview()` ~66.5–68.7ms. PostgreSQL itself was not the bottleneck at these numbers;
do not conclude otherwise without a fresh measurement.

## 13. Testing & CI

Baseline as of 2026-09-16: 49/49 tests passing (`npm test`), `tsc --noEmit` clean, `npm run lint`
0 errors (only pre-existing `<img>`/unused-var warnings), `npm run audit:datetime` 0 unsafe
patterns, production build green. **Always re-check the current count — never assume 49 stays
accurate.** CI (`.github/workflows/ci.yml`) runs the same suite across `TZ: [UTC,
America/New_York]`. When CI fails, find the actual failing command/error before changing
anything — do not assume a visible warning is the cause (see the 2026-09-16 CI incident below).

## 14. Architecture principle

One canonical business rule per calculation, reused everywhere (Dashboard, Reports, UI, exports,
API routes never re-derive their own version). If a formula exists in `lib/metrics.ts`,
`lib/customers.ts`, `lib/declarers.ts`, `lib/distribution.ts`, `lib/dashboardOverview.ts`,
`lib/currencySettlement.ts`, `lib/businessDate.ts`, or `lib/timezone.ts`, reuse it — do not
hand-roll a parallel version.

## 15. Recent significant changes (most recent first)

- **2026-10-05 — Branch Manager expense list and New Expense form restyled to the Admin expense
  design** (presentation only). Form (`components/branch-manager/BranchExpenseForm.tsx`): the
  same workspace header (title, subtitle, business-date chip) and `.ws-section` blocks as
  `NewExpenseForm` — Expense Information / Amount / Notes; fields, the three validations, the
  inline "+ New category" panel and the submitted payload are unchanged. List
  (`/branch-manager/expense`, `BranchExpenseTable`): breadcrumb, one compact filter row from
  641px (`.bm-expense-filters`, phones keep the stacked layout), category chip, bold amount,
  icon "view" action; the detail page got the same breadcrumb / back link. No schema, action,
  loader or permission change; categories remain `BranchExpenseCategory` only.

- **2026-10-05 — Branch Manager Expense Report on the shared statement paper.** Same design,
  separate data. The paper itself moved to `components/shared/StatementPaper.tsx` — presentation
  only (title, label/value header, per-currency four-column table, closing line); it reads and
  computes nothing. `ExpensesReportView` (company: BBF / Balance / Current bal, figures from
  `lib/expensesReport.ts`) and `/branch-manager/expense/report` (branch: no opening line, running
  **Total**, closing **Total recorded**, figures from `lib/branchExpenseRecords.ts` →
  `buildBranchExpenseStatement`) both render it and share nothing else. Business rule kept:
  `BranchExpenseCategory ≠ ExpenseCategory`, `BranchExpenseRecord ≠ CompanyExpense`; a branch
  record is documentation, so its report has no BBF and no "balance" wording, and stays
  Print-only. The branch is always the session's single assignment — the URL carries period,
  one of that branch's own categories and currency, never a branch id. Tests:
  `tests/branchExpenseReportStatement.test.ts` (same-named category in two branches and in the
  company list stay three records; foreign / company category ids return nothing; branch records
  move no cash, balance or company statement figure).

- **2026-10-05 — Expenses Report redesigned as an accounting statement**
  (`/finance/expenses/report`). The 2026-10-02 dashboard layout (five KPI cards, an 11-column
  grid, Type/Status/Search filters) is replaced by one compact control bar (Branch, Expense
  Category, Date, Currency) over a white "paper": BBF, the approved expenses from `Date` in date
  order with a running balance, and "Current bal" under a single / over a double rule. Business
  rule: no balance is derived in the report — BBF is the sum of `openingBalance` and Current bal
  the sum of `endingBalance` from the canonical `getExpenseCategoryBalances` (`lib/expenses.ts`)
  for the same category / branch / period, and the lines are the approved `CompanyExpense` rows
  of that period (`getCompanyExpenses`), so the running balance walks between the two canonical
  figures and matches the Reports Center's Expense Category Balances for the same period. BBF is
  therefore the stored Opening Balance, NOT opening + pre-`Date` activity (that fold has no
  roll-forward — see its own comment). CDF and USD are separate statements, never combined.
  Files: `lib/expensesReport.ts` (`buildExpenseStatement`, `getExpenseStatement`),
  `components/expenses/ExpensesReportView.tsx`, the report `page.tsx`, the `.exr-*` block in
  `app/globals.css`, `tests/expensesReport.test.ts`. No schema, action or canonical-reader change.
  Browser-verified the same day (headless Chromium against the local app): the PDF export gets
  the figures formatted as on the paper while Excel / CSV keep plain numbers (two `ExportToolbar`s
  in one row), and the app-wide `@media print` rule now also hides `.mobile-bottom-nav` — a
  printed page is narrower than the mobile breakpoint, so the tab bar was printing at the foot of
  the sheet (this affected every page printed through the browser, not only this report).

- **2026-09-16 — Faraj AI: bounded transaction/reference-number lookup added.**
  `lib/aiTransactionLookup.ts` (new) — narrow, permission-gated `findFirst`-by-`seq` lookups
  against exactly the reference formats the real UI already generates (10 transaction types), never
  a general search. 32 new tests (`tests/aiTransactionLookup.test.ts`), 200/200 total passing. See
  §16.
- **2026-09-16 — Faraj AI: Declarers added.** `declarers` `BusinessContext` section with two
  independent permission axes (financial half on `suppliers:view`, stock/dispatch half on
  `inventory:view`). 24 new tests (`tests/aiDeclarers.test.ts`), 168/168 total passing. See §16.
- **2026-09-16 — Faraj AI: Customers added, 95 tests added.** `customers` `BusinessContext`
  section (`customers:view` gated), entity resolution, knowledge base entry. Added
  `tests/ai.test.ts`/`tests/aiCustomers.test.ts` (144 tests total, up from 0 AI-specific tests).
  See §16. Commit `3d84a21`.
- **2026-09-16 — Dashboard KPI reorder.** `components/dashboard/DashboardFilteredSection.tsx`:
  moved Available Cash before Total Expenses in the KPI row (pure reorder, no data/logic change).
  Verified with `tsc --noEmit`.
- **2026-09-16 — Full-system performance instrumentation extension.** Waterfall-scanned ~19 route
  files; found and fixed one real waterfall (`app/(app)/settings/page.tsx`, 6 sequential
  independent awaits → one `Promise.all`). Extended `lib/perfMonitor.ts` with `withPerf`/
  `getOperationStats` (see §12) and wired it into 13 server actions + 8 page navigations. Added
  the Operations summary table to `PerfDiagnosticPanel`. Full validation clean (tsc/lint/49
  tests/audit/build). Commits `4528ba9`, `4cbc68d`.
- **2026-09-16 — CI failure root-caused and fixed.** GitHub Actions failed on both `verify (UTC)`
  and `verify (America/New_York)` jobs. Root cause: `package.json`'s `"test": "tsx --test
  tests/**/*.test.ts"` used an unquoted double-star glob — zsh (this dev sandbox's default shell)
  expands it automatically, but bash (CI's `run:` shell) does not, and even quoted, Node 20.18.1
  (CI's exact pinned version) doesn't resolve that glob the way Node 24 does. Fixed by switching
  to a single-star glob: `tsx --test tests/*.test.ts` — verified under Node 20+bash, Node 20+sh,
  Node 24+zsh. **Not** a date/time logic bug, despite the surface symptom touching
  `tests/dateTime.test.ts`. Commit `a21a5b7`.
- **2026-09-16 — Permanent Date/Time Architecture.** Created `lib/businessDate.ts` as the one
  canonical business-date module; `lib/format.ts`'s `fmtDate`/`fmtDateInput` are now thin
  re-export aliases. Added `lib/timezone.ts` helpers for Category B/C. Added ESLint rule +
  `scripts/dateTimeAudit.ts` + first-ever CI workflow as three enforcement layers. See
  [docs/DATE_TIME_ARCHITECTURE.md](DATE_TIME_ARCHITECTURE.md). Commit `e121364`.
- **2026-09-16 — Production business-date timezone bug fixed.** `fmtDateInput()` was using local/
  ambient `Date` getters instead of UTC getters — real production bug, could shift a business
  date backward a day depending on server timezone. Fixed via `parseBusinessDate`/
  `endOfBusinessDate` (UTC-anchored), replaced 61+ unsafe `new Date(x + "T00:00:00")` call sites.
  Commit `f656ad2`.

## 16. Faraj AI (in-app business-intelligence assistant)

Faraj AI is an EXISTING, already-built system (`lib/ai.ts`, `lib/aiProvider.ts`, `lib/aiContext.ts`,
`lib/aiIntent.ts`, `lib/aiKnowledge.ts`, `lib/aiConversationContext.ts`, `lib/aiDataQuality.ts`,
`lib/aiPeriod.ts`, `app/aiActions.ts`, `components/layout/FarajAIPanel.tsx`) — never rebuilt or
replaced; every extension below reused this exact architecture. Dual LLM provider (Anthropic/Gemini,
`lib/aiProvider.ts`, switched via `AI_PROVIDER` env var), single-shot prompt pattern (no
function-calling/tool loop), no server-side conversation persistence (chat history lives only in
browser React state; `AiUsageLog`/`AiFeedback` store anonymized metadata only, never
question/answer text).

**Business data sections currently covered** (each gated server-side by the SAME permission module
the real page itself uses — never a client-only or prompt-level check): `cash`, `branches`,
`suppliers`, `customers`, `declarers`, `goodsSettlements`, `inventory`, `expenses`, `tasks`, `goals`.
Each section reuses the canonical calculation from its own module — `lib/aiContext.ts` never
re-derives a formula.

- **Customers** (added 2026-09-16, commit `3d84a21`) — `customers:view` gated. Reuses
  `getCustomersWithBalances`/`foldCustomerBalance` (`lib/customers.ts`). Sign convention: NEGATIVE
  = customer owes Faraj (receivable), POSITIVE = credit/overpayment — see §3.
- **Declarers** (added 2026-09-16) — TWO independent permission axes, matching the real app
  exactly: financial fields (`totalDeclarers`/`totalOutstandingCdf`/`Usd`/`topBalances`/
  `paymentsThisPeriod*`) gated on `suppliers:view` (same module `createDeclarerPayment`/
  `approveDeclarerPayment` use); stock/dispatch fields (`stockByDeclarer`/
  `dispatchesThisPeriodCount`) gated on `inventory:view` (same module `createDeclarerDispatch`
  uses). Either half can be present while the other is `undefined` (never fabricated as 0) — a
  caller authorized for only one axis gets exactly that half. Reuses
  `getDeclarersWithBalances`/`foldDeclarerBalance`/`getDeclarerStockByDeclarer`
  (`lib/declarers.ts`) — Declarer Stock is a genuinely separate figure from the Declarer financial
  balance, never blended. Sign convention: NEGATIVE = Declarer owes Faraj — the SAME direction as
  Customer, the OPPOSITE direction of Supplier (there, negative = Faraj owes the supplier). Two new
  small range-scoped aggregates added to `lib/declarers.ts`
  (`getDeclarerPaymentsMadeInRange`/`getDeclarerDispatchesMadeInRange`), mirroring
  `getPaymentsMadeInRange`'s exact existing pattern — never a new formula, plain count/sum
  aggregates only.

**Entity resolution** (`lib/aiConversationContext.ts`'s `resolveEntityScope`/`entityScopeHint`) —
one shared mechanism for branch/supplier/customer/declarer names, never a separate system per
entity type. Follow-ups ("what about his stock?") inherit the previously-discussed entity; when 2+
candidates of the same type match the same fragment (e.g. "Ahmed" matching two different
customers/declarers), BOTH are carried through and an explicit `AMBIGUOUS` instruction is injected
into the prompt telling the model to ask for clarification rather than guess.

**Static knowledge base** (`lib/aiKnowledge.ts`'s `MODULE_KNOWLEDGE`) — Customers, Declarers, and
Transaction Lookup all have entries (route, purpose, actions, business rules including the
canonical formula/sign convention), consistent with §3/§8 above.

**Transaction / reference number lookup** (added 2026-09-16, `lib/aiTransactionLookup.ts`) — a
bounded, read-only resolver, never a general database search and never arbitrary
SQL/Prisma access driven by user text:

- **Detection** (`lib/aiIntent.ts`'s `detectTransactionReference`, pure, no DB): recognizes only
  the exact reference formats this app's own UI already generates — a bare/hashed number built
  from a model's own `seq` autoincrement column via `#${1000 + seq}` (SupplierPayment/
  CustomerPayment/DeclarerPayment/CustomerSale all share this convention), or a letter-prefixed
  variant of the identical formula (`EXP-`/`GS-`/`BD-`/`BP-`/`BGS-`/`DD-` for CompanyExpense/
  SupplierGoodsSettlement/BranchGoodsDispatch/BranchPayment/BranchGoodsSettlement/
  DeclarerDispatch). A bare number under 1001 is never a candidate (no real reference is ever that
  low). Explicit guards prevent misreading an amount (adjacent `CDF`/`USD`/`$`/`%`), a date
  (adjacent `/`/`-`), or a phone/account number (leading `0`) as a reference — a bare number is
  only ever a candidate when a genuine reference/transaction/payment/purchase/dispatch/invoice/
  settlement keyword appears in the message.
- **Resolution** (`lib/aiTransactionLookup.ts`, server-only): a bare/hashed number is genuinely
  ambiguous across the four types that share its numbering convention until actually queried — a
  prefixed reference is never ambiguous (each prefix maps to exactly one type). Every permission
  check (`suppliers`/`customers`/`branches`/`inventory`/`expense-management` :view, plus
  branch-level `canAccessBranch` for branch-tied records) happens BEFORE any query runs — an
  unauthorized type's table is never touched at all. Zero real matches → "not found" (same message
  whether the reference never existed or existed but was unauthorized — never a distinct "exists
  but restricted" signal, so authorization can never be probed via the lookup). Exactly one match
  → the full record (reference, type, status, date, amount, related entity,
  created/approved/rejected/cancelled/voided by-and-when where that type actually records it).
  Two or more real matches → an explicit ambiguity result naming the matched types; the model is
  instructed to ask which one, never to guess.
- **Follow-ups** — the resolved reference is carried forward client-side
  (`lastTransactionRef`/`usedTransactionRef` in `app/aiActions.ts`/`FarajAIPanel.tsx`, same pattern
  as `lastEntityScope`) and RE-RESOLVED FRESH on every follow-up turn (never cached/trusted from
  the prior turn) — a genuine business-module question ("What is our central stock?") is a topic
  switch and clears it.
- **Not supported in this phase** (disclosed limitation, not an oversight): `SupplierPurchase` and
  `GoodsReceipt` have no `seq`-based generated number in this app (only a free-text
  `invoiceNumber`/`note`) and are not included as lookup types — free-text invoice/reference string
  matching was considered but deliberately not implemented, to keep the resolver's search space
  exactly the fixed, narrow set of formats above. Full Audit Log Q&A (`AuditLog`) is a separate,
  not-yet-implemented next phase — this phase only surfaces the approver/rejecter/canceller fields
  already present on the transaction record itself, per the ticket's own explicit boundary.

**Universal date & period understanding** (extended 2026-09-16 "Universal Date & Period
Understanding") — `lib/aiPeriod.ts` resolves natural-language business periods (today/yesterday/
tomorrow, specific dates in every supported format, this/last/next week/month/year, month-to-date/
year-to-date, "from X to Y"/"between X and Y", "since X"/"before X"/"after X" (new), weekday names,
bare month names) consistently across every Faraj AI capability — Customers, Suppliers, Branches,
Declarers, and (where the record has one) Transaction Lookup's own business-date field, never a
second date parser per module. Full architecture: [docs/DATE_TIME_ARCHITECTURE.md](DATE_TIME_ARCHITECTURE.md).
Two real bugs found and fixed while building this ticket's timezone-determinism tests:

- **A previously-shipped, active bug**: `lib/aiPeriod.ts` formatted its own local-midnight-anchored
  `Date` objects through the UTC-getter-based `fmtDateInput` — silently resolving every custom-range
  period (a specific date, "since X", "last N days", "next week", etc.) to the WRONG calendar day
  whenever the ambient server process timezone was east of UTC, which includes `Africa/Lubumbashi`
  itself. Fixed with a local-getter-based formatter used only within that one file — see
  [docs/DATE_TIME_ARCHITECTURE.md](DATE_TIME_ARCHITECTURE.md)'s own "Fixed 2026-09-16" entry for
  the full account.
- **A period-carry bug**: a genuine topic switch ("What did Branch A receive yesterday?" then "What
  is central stock?") correctly reset the SECTION being discussed but silently kept answering with
  the PREVIOUS topic's period ("yesterday") — fixed in
  `lib/aiConversationContext.ts`'s `resolveSectionsAndPeriod` so a genuine topic switch resets the
  period to "today" too, unless the new message states its own period.
- An impossible calendar date ("31 February") no longer silently degrades to "the whole month" —
  `parseWrittenDate`/`resolvePeriodPhrase` now validate every candidate through the same canonical
  `isValidBusinessDate` (`lib/businessDate.ts`) the rest of the app already uses, returning null
  (never a guess) instead.
- Customer/Declarer "as of" historical balances were previously unsupported (only Branch/Supplier
  had an `AsOf` function) — added `getCustomerBalancesAsOf`/`getDeclarerBalancesAsOf`
  (`lib/customers.ts`/`lib/declarers.ts`), mirroring `getSupplierBalancesAsOf`'s exact shape, never
  a new formula.
- Historical STOCK "as of" a past date remains unsupported (disclosed, not attempted) —
  `isBalanceQuestion` deliberately does not fire for stock-only phrasing, so Faraj AI never shows
  today's live stock and implies it's historical.

**Automated test coverage** (added 2026-09-16, previously zero) — `tests/ai.test.ts` (general pure
logic: intent detection, period parsing, conversation context, data quality, knowledge base),
`tests/aiCustomers.test.ts`, `tests/aiDeclarers.test.ts`, `tests/aiTransactionLookup.test.ts`,
`tests/aiDateUniversal.test.ts` (entity+date, follow-up+date, topic-switch period reset, ambiguity/
invalid dates, and true multi-timezone determinism under `UTC`/`Africa/Nairobi`/
`Africa/Lubumbashi`/`America/New_York`/`Asia/Dubai`) — 250 tests total, no database, no production
data, deterministic fixtures only. `lib/aiPeriod.ts` and `lib/aiTransactionLookup.ts` carry an
`import "server-only"` marker despite the tested parts being pure logic; made testable via a
`pretest` hook (`scripts/ensureServerOnlyStub.ts`) that recreates a benign, non-throwing local
stub — verified to have zero effect on the real Next.js build (the real npm `server-only` package
was tried first and reverted: its actual implementation throws unconditionally, relying on bundler
dead-code-elimination that only happens for Next's own bundling, not for `tsx --test`).

**Not yet implemented** (explicitly deferred, next phases): full Audit Log Q&A, free-text
invoice/reference-number search (SupplierPurchase/GoodsReceipt), historical stock reconstruction,
Central Stock/Branch Stock per-product detail, Cash Flow ledger integration, General Report
integration, conversation persistence across sessions. See §17 below.

## 17. Known open items / remaining risk

- Phase 13 performance table (§12) has real infrastructure but close to zero recorded samples
  until real production traffic exercises the newly-instrumented actions/routes — do not read an
  empty/thin table as "nothing is slow."
- No way to directly confirm a given GitHub Actions run went green from this environment (no
  `gh`/API access) — check manually after any push that touches CI-relevant files.
- Several named routes from the 2026-09-16 performance ticket (Customer Sales/Payments, Branch
  Accounts/Goods/Payments, Supplier Purchases/Payments, Declarer Stock/Dispatch pages, Reports
  export generation, Users) have not been individually re-read for waterfalls this pass — the
  broad grep-based scan found no alarming ratio there, but it wasn't a full manual read.
- Client-side render performance (large tables, re-renders) and Render/network-latency separation
  have not been investigated — no browser automation or Render metrics access from this
  environment.
- Faraj AI: no Customers/Declarers subheading in the full AI-generated Business Summary's fixed
  section list (`summarySchemaInstruction` in `lib/ai.ts`) yet — a separate, not-yet-requested
  structural change. `buildCustomers`/`buildDeclarers`'s actual Prisma fetch, and every
  `lib/aiTransactionLookup.ts` per-type finder (`findSupplierPayment` etc.), aren't exercised by an
  automated test (no live DB in this repo's CI) — only their pure logic
  (`summarizeCustomerBalances`/`summarizeDeclarerBalances`/`combineTransactionMatches`/
  `authorizedTransactionTypes`) is, consistent with every other section's own untested
  DB-touching wrapper. Transaction lookup doesn't cover `SupplierPurchase`/`GoodsReceipt` (no
  `seq`-based number exists for either) or free-text invoice/reference search (deliberately out of
  scope this phase). Audit Log Q&A, Central/Branch Stock detail, Cash Flow ledger, General Report
  integration, and conversation persistence remain unimplemented — see §16.
