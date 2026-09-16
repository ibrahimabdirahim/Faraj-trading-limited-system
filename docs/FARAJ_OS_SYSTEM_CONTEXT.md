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
stay parallelized (`Promise.all`); see `app/(app)/page.tsx`.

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

## 16. Known open items / remaining risk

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
