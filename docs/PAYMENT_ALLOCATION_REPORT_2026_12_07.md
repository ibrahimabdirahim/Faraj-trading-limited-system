# Payment branch deduction: final report (2026-12-07)

Prepared on `review/payments-transport-reports` on top of `95eb23c`, and released together with the declared-stock and Central Stock pricing work (see `FARAJ_OS_SYSTEM_CONTEXT.md`).

## 1 and 3. Payment form inventory (frontend)

"Company" and "Branch" say whose money moves. "Matrix" is `tests/paymentFormMatrix.test.ts`.

### Screens that move company cash or a branch balance

| No. | Module | Form | Component (`components/`) | Backend (create / update) | Main amount | Charges | Branch selector | Direction | Funding source | Approval | Test coverage |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Supplier payments | Pay Supplier | `suppliers/PaySupplierForm` | `create/updateSupplierPayment` | CDF, USD | Yes | Optional | Out | Branch if selected, else company | approve / unapprove | Matrix 8, mixed 2, authorization |
| 2 | Supplier payments | Receive Cash from Supplier | `suppliers/PaySupplierForm` | same, `receive_cash` | CDF, USD | No | Label only | In | Company receives | approve / unapprove | Matrix 4, mixed 2 |
| 3 | Declarer payments | Pay Declarer | `suppliers/PayDeclarerForm` | `create/updateDeclarerPayment` | CDF, USD | Yes | Optional | Out | Branch if selected, else company | approve / unapprove | Matrix 8, mixed 2, authorization |
| 4 | Transport | Pay Transport panel (obligation or "Other") | `suppliers/PayTransportButton` | `createTransportPayment`, `createDriverPayment` | One currency | Yes | Optional | Out | Branch if selected, else company | approve / unapprove | Matrix 16, authorization |
| 5 | Transport | Payment against an obligation, and its edit | `suppliers/RecordTransportPaymentForm` | `create/updateTransportPayment` | One currency | Yes | Optional | Out | As row 4 | as row 4 | Shares row 4's handlers |
| 6 | Transport | Edit "Other" driver payment | `suppliers/EditDriverPaymentButton` | `updateDriverPayment` | One currency | Yes | Optional | Out | As row 4 | approve / unapprove | Shares row 4's handlers |
| 7 | Expenses | General Expense | `expenses/NewExpenseForm` | `create/updateCompanyExpense` | One currency | No field | Optional | Out | Branch if selected, else company | submit, approve, reject, unapprove, cancel | Matrix 4, Cancel 2 |
| 8 | Customers | Receive Payment | `customers/ReceiveCustomerPaymentForm` | `create/updateCustomerPayment` | CDF, USD | No | Label only | In | Company receives | approve / unapprove | Matrix 4, mixed 2 |
| 9 | Branch accounts | Cash Collection | `branches/accounts/RecordBranchPaymentForm` | `create/updateBranchPayment` | CDF, USD | Yes | Required (sender) | In to company | Company receives; sending branch pays charge | own approval or Daily Report approval | Matrix 4, mixed 2, authorization, report route |
| 10 | Branch accounts | Give Cash | same component | `create/updateBranchCashGiven` | CDF, USD | Yes | Required (receiver) | Out to branch | Company pays amount and charge | approve / unapprove | Matrix 4, mixed 2, authorization |
| 11 | Branch accounts | Branch to Branch | `branches/accounts/RecordBranchToBranchPaymentForm` | `create/updateBranchToBranchPayment` | CDF, USD | Yes | From and To | Transfer | Sending branch pays both | approve / unapprove | Matrix 4, mixed 2, authorization |
| 12 | Finance | Add Currency Conversion | `finance/AddConvertedUsdForm` | `createCurrencyConversion` | Both directions | No | None | Exchange | Company | approve / unapprove | Matrix 2 |
| 13 | Finance | Edit Currency Conversion | `finance/EditConversionForm` | `updateCurrencyConversion` | Both directions | No | None | Exchange | Company | as row 12 | Matrix 2 (with row 12), source check |
| 14 | Finance | Opening Cash Balance | `finance/OpeningBalanceForm` | `create/updateOpeningCashBalance` | CDF, USD | No | None | Sets a balance | Not a payment | none | Not in the matrix |
| 15 | Expenses | Expense Settlement | `expenses/NewExpenseForm` | `create/updateCompanyExpense` | One currency | No | Required | Branch debt | Branch balance only | as row 7 | Matrix 2, Cancel 2 |

### Screens that record money but move no cash

None has a payment charges field, and none is a source of the company cash ledger. They were identified and their handlers noted; they have no new tests.

| No. | Form | Component (`components/`) | Backend | Why no cash moves |
|---|---|---|---|---|
| 16 | Supplier Goods Settlement | `suppliers/RecordGoodsSettlementForm` | `createSupplierGoodsSettlement` | Goods |
| 17 | Branch Goods Settlement | `branches/accounts/RecordBranchGoodsSettlementForm` | `create/updateBranchGoodsSettlement` | Goods |
| 18 | Record / Edit Purchase | `suppliers/RecordPurchaseForm` | `create/updateSupplierPurchase` | Debt |
| 19 | Record Transport | `suppliers/RecordTransportForm`, `RecordTransportButton` | `createTransport` | Debt |
| 20 | Transport detail edit | `suppliers/TransportDetailModal` | `updateTransportDetails` | Debt |
| 21 | Declarer Dispatch | `suppliers/DeclarerDispatchForm` | `create/updateDeclarerDispatch` | Stock; driver advance is information only |
| 22 | Branch manager's Branch Expense | `branch-manager/BranchExpenseForm` | `createBranchExpenseRecord` | Reporting only |
| 23 | Supplier opening balance | `suppliers/AddSupplierForm`, `SupplierRowActions` | `create/updateSupplier` | Starting debt |
| 24 | Declarer opening balance and goods | `suppliers/DeclarerForm` | `create/updateDeclarer` | Starting debt and stock |
| 25 | Customer opening balance | `customers/CustomerForm` | `create/updateCustomer` | Starting debt |
| 26 | Driver opening balance | `inventory/DriverForm` | `create/updateDriver` | Starting debt |
| 27 | Transport opening balance | `suppliers/TransportOpeningBalanceForm` | `saveTransportOpeningBalance` | Starting debt |
| 28 | Branch goods opening balance | `branches/accounts/BranchGoodsOpeningBalanceForm` | `setBranchGoodsOpeningBalance` | Starting debt |
| 29 | Branch profit opening balance | `branchProfit/BranchOpeningBalanceForm` | `setBranchOpeningBalance` | Starting profit |
| 30 | Expense opening balance | `expenses/ExpenseOpeningBalanceForm`, `NewCategoryForm` | `saveExpenseOpeningBalance` | Starting figure |
| 31 | Record Sale | `customers/RecordSaleForm` | `create/updateCustomerSale` | Not in the cash ledger |

## 2. Backend handlers inspected

- Create, update, approve, unapprove and delete for: supplier, declarer, transport, driver, customer, Cash Collection, Give Cash and Branch to Branch payments.
- Expenses: create, update, submit, approve, reject, unapprove, cancel, delete.
- Currency conversions and opening cash balance.
- Daily Report: approve, unlock, trash, restore, permanent delete.
- Other deleting routes: Declarer Dispatch, branch, supplier, declarer, driver, financial reset, system reset.
- API POST routes (export, statement export, logout) write no financial data.

## 4. Funding rules implemented

One function decides who pays a charge: `chargeFundingFor` in `lib/paymentCharges.ts`. All seven approval handlers and the Daily Report route use it. Principal amounts are placed by the ledger readers from the stored record (payment type and `affectsBranchBalance`). There is no single object holding amount, total and direction.

| Payment | Amount | Charge |
|---|---|---|
| Supplier, Declarer, Transport, Driver | Branch if selected, else company | Same source as amount |
| General Expense | Branch if selected, else company | No field |
| Cash Collection | Company receives | Sending branch |
| Give Cash | Company pays | Company |
| Branch to Branch | Sending branch pays, receiver gets it | Sending branch |
| Receive Cash, customer payment | Company receives | No field |

## Fixes made in this round

1. Declarer, transport and driver approve, unapprove and delete now check branch access.
2. Approving a Daily Report books the charge of each Cash Collection it approves; unlocking reverses it.
3. Supplier and Declarer payments reject a paying branch that is not a real branch.
4. Deleting a Declarer Dispatch removes the charge records of the pending transport payments it deletes.
5. The financial reset of supplier payments removes their charge records.
6. A branch with declarer, transport, driver, customer, Give Cash, Branch to Branch or branch-paid expense records can no longer be hard-deleted.
7. The seven charge funding decisions were moved into one function.

Earlier uncommitted rounds: supplier, declarer, Cash Collection and Branch to Branch charge booking; stale edit forms; Edit Conversion recalculation; delete cleanup; declared stock price display.

## 5. Files modified

- Server: `app/actions.ts`, `lib/paymentCharges.ts`, `lib/branchDailyLink.ts`, `lib/metrics.ts`.
- Payment forms: the components named in rows 1–14, plus `shared/PaymentChargesField`.
- Declared stock price (earlier round): `lib/declarerFifo.ts`, `lib/declarers.ts`, `lib/declarerMovementHistory.ts`, `lib/inventoryExport.ts`, `lib/stockPriceChange.ts`, `inventory/DeclarerStockGroupModal`, `inventory/SetStockPriceModal`, `products/EditProductForm`, `suppliers/DeclarerDetailModal`, `scripts/declarerFifoReconcile.ts`.
- Pricing rules (final round): `lib/stockCosting.ts`, `lib/centralStockPrice.ts`, `lib/distribution.ts`, `lib/centralSourceRate.ts`, `app/actions.ts`; read-only `scripts/auditDeclaredStockPricesReadonly.ts` and `scripts/reconcileFinancialReportsReadonly.ts`; `scripts/reconcile-transport-history.ts`; tests `centralStockOutCostSource`, `centralStockWeightedAverage`, `setStockPrice`.
- Tests: `paymentFormMatrix`, `branchPaidPaymentCharges`, `declarerStockPriceDisplay` (new); `paymentCharges`, `productEditSetNewPrice`, `transportOpeningBalance`, `branchTransactionConnectionAudit`, `generalReportRestructure`, `historicalCompatibility` (updated).
- Other: `scripts/auditBranchPaidChargesReadonly.ts` (new, read-only), `docs/FARAJ_OS_SYSTEM_CONTEXT.md`, this report.

## 6. Database changes

None. No schema change, no migration, no data rewrite.

## 7 to 10. Results

| Check | Result |
|---|---|
| Payment matrix | 104 of 104 pass |
| Full test suite | 3,001 tests: 2,997 pass, 0 fail, 4 skipped (local database). Without a database, as in CI, 14 tests fail identically before and after this release |
| TypeScript | Clean |
| ESLint | 0 errors, 48 warnings |
| Production build | Passes (built on a scratch copy) |

The 4 tests that failed earlier were traced to the records behind them: they did not yet expect branch-paid transport payments (and their charge) to be absent from company cash and present on the branch. They and `scripts/reconcile-transport-history.ts` were updated to the final funding rule and pass.

## 11. Dashboard and ledger verification

For every matrix case after approval, these were read and compared with the expected movement:

- Company cash ledger: one line for the amount and one for the charge, only when company money paid.
- Dashboard summary cash.
- Branch list balance, branch detail popup and branch statement closing balance.
- Branch statement: one line per movement.
- Expense report: each charge or expense listed once.

`scripts/reconcileFinancialReportsReadonly.ts` additionally compares cash, branch balances, transport and charge records across the General Report, dashboard sources, statements and ledger; on the local database all agree.

Not checked per transaction: Reports Center exports, the one-day Daily Operations Report and the payment history tables.

Screens were last submitted in a real browser in the previous round. This round changed server code only and was tested through the server actions.

## 12. Remaining limitations

**Rules that existing data limits**
- A branch-paid transport or driver payment reduces the branch in its own currency only: no exchange rate is saved on these records.
- A payment saved earlier with a branch as a reference only stays company-paid when edited without changing the branch. Choosing a different branch makes it that branch's money.
- A legacy Cash Collection marked "company pays the branch" books its charge to company cash.
- Charges approved before these changes are not moved. The local database has none affected; production is unchecked.
- Conversions edited before the Edit Conversion fix may hold a converted amount up to 10% off.

**Behaviour that changed**
- A branch-restricted user can no longer approve, unapprove or delete declarer, transport or driver payments for another branch, or ones with no branch. This matches supplier payments.

**Not changed**
- The one-day Daily Operations Report is a branch cash view built from Daily Reports. It does not include Give Cash or Branch to Branch amounts, but does include a charge the branch paid.
- A charge appears on a branch statement as "General Expense — Operating Expenses".
- The driver advance on Declarer Dispatch never affects cash.
- The full system reset was not verified for consistency between payments and charge records.
- No payment form has a Cancel action; only expenses do. An approved payment must be unapproved before editing.

## 13. Production

No production record was read or modified while preparing this release. The three read-only production audits (declared-stock prices, branch-paid charges, report reconciliation) had not been run when it was committed, so production reconciliation is not verified. Tests ran against the local `faraj_test` database; their fixtures were removed and no orphan charge records remain.

## Verification table

| Requirement | Status | Evidence |
|---|---|---|
| Supplier payment allocation | Verified | Matrix: CDF, USD, mixed, branch and none, charges, ledgers |
| Declarer payment allocation | Verified | Same coverage |
| Transport payment allocation | Verified, one limit | Branch-paid affects own currency only |
| Driver payment allocation | Verified, one limit | Same limit |
| General expense allocation | Verified | Matrix and Cancel tests |
| Cash Collection allocation | Verified | Sending branch pays charge; Daily Report route tested |
| Give Cash allocation | Verified | Company pays amount and charge |
| Branch-to-Branch allocation | Verified | Sender pays; company cash unchanged |
| Incoming payment handling | Verified | Receive Cash and customer: inflow only |
| Editing and reversal | Verified | Unapprove, edit, re-approve, delete; second approval refused |
| CDF and USD handling | Verified | Single and mixed; saved record rate used |
| Company cash reconciliation | Verified for the movements tested | Ledger lines and dashboard cash |
| Branch balance reconciliation | Verified for the movements tested | List, popup, statement and General Report agree |
| All 31 screens accounted for | Accounted for; 1–13 and 15 tested | Row 14 and rows 16–31 have no new tests |
