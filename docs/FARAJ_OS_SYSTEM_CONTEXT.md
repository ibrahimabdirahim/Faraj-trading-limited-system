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
Central Stock → Customer Sale (goods sold leave Central Stock, since 2026-10-07)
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
- **Form price autofill (owner rule, 2026-10-08 — supersedes the 2026-09-22 "last purchase
  price" rule):** AFTER goods are in Central Stock, Branch Goods Dispatch "Unit Price", Customer
  Sale "Unit Price", Supplier Goods Settlement "Unit Value" and Branch Goods Settlement "Unit
  Value" pre-fill from the CURRENT Central Stock price — `getCentralStockPrices`
  (`lib/distribution.ts`, the same unitCost/costCurrency the Central Stock screen shows, costed
  products only, one read for the whole catalogue) carried on the product options as
  `centralUnitCost`/`centralCostCurrency`, applied through `defaultCentralPriceIn`
  (`lib/productDefaultPrice.ts`: same currency = the price; other currency = converted at the
  form's own rate; no Central price or no rate = empty field, never a purchase price, base cost
  or guess). `resolveBranchSettlementLineCosts` applies the same default server-side when no unit
  value is sent. The default is editable and never feeds the engine (outflows are valued by the
  moving average on their own). BEFORE Central nothing changed: the Purchase form has no price
  autofill and Declarer Dispatch prices from the declarer landed cost. `lastPurchasePrice` still
  rides on the options for reference only. Guarded by tests/centralStockPriceAutofill.test.ts.
- **Mobile form footers (2026-10-16):** every form shell (FormWorkspace and the hand-rolled
  `.overlay-ws/.modal-ws` forms) is sized by its own fixed `inset:0` overlay — the modal is
  `height:100%` of it, header/footer `flex:none`, `.modal-body` the only scroll region, the
  footer padded by `env(safe-area-inset-bottom)`. The two later mobile `.overlay{padding…}` rules
  are scoped `.overlay:not(.overlay-ws)`: they used to reach the workspace (same specificity,
  later in the cascade) and the padding pushed the 100dvh modal past its `overflow:hidden`
  overlay — on an iPhone the safe-area insets (~80px) hid the whole action footer, on Android
  (0 insets) 16px was clipped. Phone dialogs (plain `.modal`) now also cap at the padded overlay
  with a pinned head/foot and scrolling body. `.overlay-ws{padding:0}` must never be out-ordered
  by a plain `.overlay` padding rule again (tests/mobileFormFooter.test.ts).
- **Installed app (Android / iOS) shell audit (2026-10-16):** the installed PWA renders the same
  phone shell as the browser; `tests/installedAppShell.test.ts` pins what this audit added on top of
  tests/pwaMobileShell + tests/mobileFormFooter. Measured in Chromium emulation (iPhone 13 / SE /
  820 / 1440) the shell was already stable (fixed topbar + bottom nav, `.content` the only scroller,
  dvh + safe-area sizing, tables scroll inside `.table-wrap`, 44px targets). Four things escaped it,
  fixed in the ≤768px block of `app/globals.css` plus one component: (1) controls under 16px zoom
  the iOS viewport — the generic `select,textarea{font-size:16px}` rule lost to `.field` (13px), so
  `.field, select.field, input.field, textarea.field, .cur-input input, .search input{font-size:16px}`
  on phones (desktop density unchanged) and `.field, select.field, input.field{max-width:100%}`
  because a `width:auto` select sizes to its longest option; (2) card-head action groups ran off
  the right edge (Finance "Opening Cash Balance" lost *Set Opening Balance* at 390px) —
  `.card-head{flex-wrap:wrap}` and `.card-head > div{flex-wrap:wrap; min-width:0; max-width:100%}`;
  (3) the Dashboard period filter never scrolled and hid the alerts control —
  `DashboardFilteredSection` gave `.rank-filter-bar` inline `flex:none`, so it stayed ~1066px wide
  (overflowed an 820px tablet; as a flex item its own `overflow-x:auto` never engaged on phones);
  now `flex:"0 1 auto"; minWidth:0` and `.dash-title-row .rank-filter-bar{width:100%; max-width:100%;
  min-width:0}` on phones; (4) `@media (display-mode: standalone), (display-mode: minimal-ui)`:
  `html, body{overscroll-behavior-y:none}` (no Android pull-to-refresh / iOS rubber-band of the
  whole shell; `.content`/`.modal-body` keep their own contained overscroll) and
  `-webkit-touch-callout:none` on nav items and buttons. Nothing resized or hidden. No real device
  or WebKit was available: iOS behaviour is verified by rule, not by device.
- **iOS: form footers invisible on the iPhone (2026-10-16, follow-up):** the shell geometry above
  was correct in Chromium AND WebKit (Playwright `webkit`, iPhone 13/SE/820/1440: footers 0px
  clipped on every form), yet the iPhone still lost them. Two iOS-only behaviours, pinned by
  `tests/iosFormFooter.test.ts`: (1) **focus zoom** — iOS Safari zooms the page when a focused
  control is under 16px and does not zoom back out on blur; the fixed `inset:0` shell is sized by the
  layout viewport, so once zoomed its footer (and right edge) are off the visible screen on every
  form until the user pinches out. Inside every workspace form the density rules (`.modal-ws .field`
  14px, `.modal-ws .cur-input input` 14px, `table.txf-table td .field` 13px…) outranked the phone
  16px rules, so 13–14px controls remained (measured). Fixed by ONE phone rule allowed `!important`
  (a platform constraint, not a density choice): `input:not([type="checkbox"]):not([type="radio"])
  :not([type="range"]):not([type="file"]), select, textarea{font-size:16px !important}` in the
  ≤768px block; desktop keeps its density. (2) **keyboard** — Android shrinks the layout viewport
  for the keyboard (footer rides up), iOS shrinks only the visual viewport (footer stays behind the
  keys, and the installed app has no accessory bar to dismiss it). `components/shared/ViewportVars`
  (mounted once in `app/layout.tsx`) mirrors `window.visualViewport` into `--vv-h/--vv-top` via the
  pure `lib/viewportVars.ts` (set only when visual ≠ layout viewport; never while pinch-zoomed);
  `.overlay{top/height/left/width: var(--vv-top/--vv-h/--vv-left/--vv-w, 0px|auto)}` on phones sizes
  every form shell and dialog (28 workspace shells + 46 plain dialogs, all under `.overlay`) to the
  visible RECTANGLE — `auto`, not `100%`, so at rest `inset:0` alone sizes the shell. **Keyboard
  detection is zoom-independent** (2026-10-16 follow-up 2): the visual viewport is in CSS px of the
  current zoom, so "height < layout height" cannot tell zoom from keyboard; the test is
  `documentElement.clientHeight − vv.height × vv.scale ≥ 3px` (how much of the layout viewport the
  keyboard covers, in layout px, at any scale — no keyboard height assumed; `clientHeight` because
  iOS scales `innerHeight` with pinch-zoom). So: zoomed without keyboard → untouched (user-controlled
  zoom is never reset); zoomed WITH keyboard → the shell takes the zoomed visible rectangle incl.
  left/width, footer above the keys; Android/desktop → never (layout viewport shrinks with the
  keyboard there). `applyViewportVars` toggles `html[data-vv]`, under which the footer drops its
  home-indicator padding (the keyboard covers the indicator then). The whole lifecycle lives in
  `attachViewportTracking(window, document)` (DOM-shaped, dependency-free; the React component is a
  one-line `useEffect` binding): events coalesce to one frame; the focused control is re-revealed
  (`scrollIntoView({block:"nearest"})`) only when the visible HEIGHT changes — never on a pan, so it
  cannot fight the user's scrolling; dispose removes every listener, cancels the pending frame and
  clears the vars. Unit-tested end to end with fakes (open → pan → zoom → release → close → cycles →
  unmount) and driven through the REAL `visualViewport` events in Chromium AND WebKit: keyboard →
  shell 0–364, footer 299–364, field back in the body; pan → 180–544; 1.5× zoom + keyboard →
  shell 100–343 × 40–300 with the footer at 278–343; zoom released → full shell. Known residual: at
  high zoom with the keyboard up the body region can be shorter than one field (a 243px-tall
  visible region leaves ~46px of body in Goods Dispatch) — the field is top-aligned and the footer
  stays visible; nothing is hidden to make room — the body remains scrollable, so the field's lower
  edge and anything under it are reached by scrolling (measured: 29px of scroll). Dialog coverage
  (close-out, 2026-10-16): 46 plain `.overlay` shells in 44 files (+2 `.overlay-lg`, +28 workspace
  shells); 6 dialogs individually driven through rest → keyboard → zoom+keyboard → release → close
  in Chromium AND WebKit (Set New Price, Product detail, Sale detail, User detail, New expense
  category, Declarer stock group); the rest are covered structurally by `tests/iosFormFooter.test.ts`
  (every shell is `.overlay > .modal > .modal-body`, no per-dialog viewport sizing, the (0,4,0) phone
  dialog rule caps them all). Set New Price never handled Escape (only `components/shared/Modal.tsx`
  does among plain dialogs) — pre-existing, unrelated to the viewport work, left as is. No physical
  iPhone was available: the iOS zoom/keyboard behaviours themselves (what fires those events) are
  verified by rule; real-device acceptance is pending.
- **Goods Received editable until approved · Branch Manager price lock · Purchase last-price
  autofill (owner decisions, 2026-10-17):** guarded by tests/goodsReceivedEditingAndPurchaseAutofill.test.ts.
  (1) "Goods Received" on the branch side IS the Branch Goods Dispatch (`/branch-manager/receive-goods`
  renders the Admin Goods Dispatch workflow); its related payment is the Branch Payment. A dispatch
  can now be corrected in every pre-approval status — `BRANCH_DISPATCH_EDITABLE_STATUSES =
  draft | submitted | rejected` (lib/branchPriceLock.ts, shared by `updateBranchGoodsDispatch` and
  the row actions): same record, same number, lines + draft stock movements fully replaced, version
  bumped; the write is `updateMany` guarded by status AND version so a stale form or a just-approved
  record is never overwritten (STALE_VERSION_ERROR); a submitted record stays submitted (the approver
  sees the corrected content), rejected returns to draft as before. Approved is locked ("Unapprove it
  first"), approval still requires `submitted` + the Central Stock gate. Branch Payment was already
  editable while unlocked and locked by approval — unchanged, pinned. No permission widened.
  (2) A Branch Manager (Role.key `branch_manager`) enters QUANTITIES; unit prices on the branch side
  are Head Office's. Receive Goods and Goods Settlement forms show the price/unit value read-only
  (`lockPrices`, passed only by the /branch-manager pages — Admin pages keep editable prices before
  approval), and the server enforces it for that role regardless of the client:
  `applyHeadOfficePricesForBranchManager` (create/updateBranchGoodsDispatch) replaces every line's
  price with the price already stored on the record for that product, else the CURRENT Central Stock
  price in the dispatch currency at the dispatch's rate (`resolveHeadOfficeDispatchPrices`); no
  Central price / no rate / free-text line → explicit error, never 0 or the client's number.
  `lockSettlementUnitValues` (create/updateBranchGoodsSettlement) drops the manager's unit values so
  `resolveBranchSettlementLineCosts`' existing Central default applies (stored values kept on edit).
  Costing, valuation, the gate, approval and balances never see these helpers.
  (3) SUPPLIER PURCHASE autofill — supersedes the 2026-10-08 note that the Purchase form has no
  price default: picking a product fills its unit price from the product's most recent ELIGIBLE
  purchase — `getLatestPurchasePriceByProduct` (latest non-voided line with unitCost > 0; purchases
  have no approval lifecycle, void is their one terminal state), carried on
  `getPurchaseProductOptions()` (catalogue + lastPurchasePrice/Currency, NO Central price) and
  applied by `defaultLastPurchasePriceIn` (lib/productDefaultPrice.ts: same currency → the price;
  other currency → converted at the form's rate; no rate / no history → empty field, never baseCost,
  never a guess). Only a product CHANGE autofills (`autofillChangedProducts` in
  RecordPurchaseForm; a row count change never re-prices), the value stays editable, the options load
  with the page (no late async fill), and saving writes only the purchase — never the product or any
  historical purchase. Not supplier-specific: the lookup is per product, as the data model is.
  **Audit fixes (2026-10-17, tests/branchDispatchEditRacesAndRateLock.test.ts — real database):**
  (A) `updateBranchGoodsDispatch`'s claim is `where: { id, version, status: existing.status }` and every
  lifecycle action on a dispatch (submit / approve / unapprove / reject / cancel) bumps `version`, so
  a form that did not see a status change is refused as stale (STALE_VERSION_ERROR): a submission is
  never undone to draft, a rejection never cleared, by a stale save. A form that knowingly edits a
  rejected record still returns it to draft for resubmission (pre-existing transition). Daily-reports-
  only recorders (no branches:edit) keep their pre-existing rule — own DRAFTS only. (B) For the
  Branch Manager role the rate is never the client's: `companyRateForBranchManager()`
  (getCurrentExchangeRate, lib/currencySettlement.ts — the same timeline the forms prefill) converts a
  cross-currency Central price and is snapshotted as the record's `exchangeRate` (an accounting input:
  foldBranchGoodsBalance converts with it) — on dispatches AND settlements (create/update); no company
  rate → no rate stored and a cross-currency Central price is refused with an explicit error. The forms
  show the rate read-only under `lockPrices`. Admin behaviour unchanged. Duplicate lines of one product
  are matched to stored prices IN ORDER (k-th line ↔ k-th stored line), never one borrowed price. A
  stored price/unit value is kept only while the record keeps its currency — re-expressing a dispatch
  or settlement in the other currency reprices every line from Central at the company rate (a CDF
  figure is never saved under a USD record unconverted). With NO company rate: same-currency
  dispatches save at the Central price with `exchangeRate: null`; cross-currency dispatches are
  refused; an itemized settlement is refused either way ("Enter the exchange rate." — its effect is
  applied in both currencies, existing rule) — tests/branchManagerNoCompanyRate.test.ts proves this
  against the real database by intercepting the rate module (the timeline itself is never written).
  tests/branchStockCarryingValue.test.ts's "L" is scoped to its own transfer (set of pre-existing
  snapshot lines before = after), since real approvals legitimately carry snapshots.
- **User Management: email uniqueness, account creation + password, own account (2026-10-17):**
  investigation of "the system says the email is already assigned although it is new" and "user
  creation / password setup not working" — guarded by tests/userAccountManagement.test.ts (real DB).
  Verified by code and tests: the Add User flow is admin-set temporary password → bcrypt hash →
  `createUser` → the user signs in with email OR username (lowercased) + that password through the
  one `login` action; `resetUserPassword` (generated) / `setUserPassword` (chosen) replace it and
  revoke sessions; nothing is ever stored in plaintext. No defect was found in that chain in this
  environment (the local DB had no case/duplicate anomalies; production data could not be
  inspected). What WAS changed: (1) `createUser`/`updateUser` check email AND username
  CASE-INSENSITIVELY (`findUserByIdentity` — a legacy "Ali@…" row must block "ali@…", since login
  lowercases and two case-variants would be one unreachable account) and the duplicate message now
  NAMES the holder and its status ("already used by Kabongo M. (inactive account)…") so an admin who
  believes an email is new can find the existing — possibly inactive/locked — account; (2) a
  concurrent duplicate (both pre-checks pass, the DB unique index stops the loser) is caught
  (`uniqueViolationIdentity`, P2002) and reported with the same message instead of a generic
  failure — exactly one account ever exists; (3) Settings → My Account now shows the signed-in
  user's own details (`components/settings/MyAccountCard.tsx`: name, username, email, role, branch
  access, status, last sign-in) from the SESSION user id only (checkPageAccess) — no client id, no
  password hash/sessions/overrides, read-only, for every authenticated user; editing stays in User
  Management under its permissions. Permissions re-verified: every user action requires the
  user-management permission server-side; self-guards (own role / deactivate / lock / delete) hold.
- **Declarer Stock display-currency selector (2026-10-19):** the Inventory → Declarer Stock summary
  row used to print every native-currency total of a declarer joined into ONE cell ("1,200,000 CDF ·
  800 USD") — a presentation defect; the aggregation beneath (`totalValueByCurrency`, per-currency
  native sums) was never blended and is unchanged. Each `DeclarerStockGroup` now also carries
  `valueIn.CDF/USD` (`declarerValuationIn`, lib/declarerStockCost.ts — pure): rows whose pool is in
  the chosen currency are exact (`native`); nonzero rows in the other currency enter ONLY through
  the current company rate (`getCurrentExchangeRate`, the same rate/direction/rounding every row's
  own `stockValueCdf/Usd` already uses) and are counted as `converted`; a nonzero other-currency row
  with no company rate makes the valuation `complete:false` → the cell shows "—" (never a partial
  figure, never the other currency's number, never a silent 0); a genuine net-zero is a real "0 FC"/
  "$0", distinct from missing. The card has a `CurrencySelect` (components/shared — listbox roles,
  keyboard, touch, checkmark, code + Settings name: "USD — US Dollar", "CDF — Congolese Franc"; the
  options are the system's two book currencies, lib/currencyOptions.ts); the initial selection is
  the company's Primary currency (Settings), the selection is view state only (never persisted). The
  heading reads "Stock Value (USD|CDF)", every cell shows that currency only (an "incl. converted"
  note marks company-rate conversions), and the total row ("Total (CDF)", n declarers, aggregate
  units) sums COMPLETE valuations only and says "k of n declarers valued" when some can't be
  expressed. The declarer's "View All" dialog follows the same selection per row and in its total.
  Product counts, quantities, status, sorting, View All / Declarer Dispatch, the Central/Branch
  tables and the summary cards (USD valuation snapshots — already single-currency) are untouched;
  no costing, landed-cost or snapshot logic changed. tests/declarerStockCurrencySelector.test.ts.
  **Rate source (owner rule, 2026-10-19, same day):** the other-currency figure uses the exchange
  rates RECORDED ON THE PURCHASES, never the company timeline. Under the established costing method
  (one perpetual quantity-weighted average per purchase currency; remaining = purchased − dispatched)
  that is `landedCostInOtherCurrency` (lib/declarerStockCost.ts): the same weighted average over the
  chosen pool's lines, each line's landed value (goods + fee + line transport) converted at ITS own
  `SupplierPurchase.exchangeRate` (a Set New Price restart line carries the rate recorded with it;
  Opening Goods has none) — so a later purchase's or the company's rate can never revalue an earlier
  purchase. Any pool line without a usable rate (none, ≤ 0, non-finite, Opening Goods) → the figure
  is UNAVAILABLE ("—"), never estimated or borrowed. Carried per row as
  `DeclarerStockRow.valueAtPurchaseRates.{CDF,USD}`; `DeclarerStockGroup.valueIn` and the table /
  dialog read only that. `stockValueCdf/stockValueUsd` on the row (company-rate display convention,
  2026-09-18) are unchanged and still feed the Declarer Stock Report / General Report — an owner
  decision is pending on whether those should move to purchase rates as well.
  tests/declarerStockPurchaseRateValuation.test.ts (real DB, known values).
  **Opening Goods exchange rate (2026-10-19):** `DeclarerOpeningStock.exchangeRate Float?` (migration
  `20261019120000_declarer_opening_stock_exchange_rate`, additive, nullable — existing rows keep NULL,
  nothing is back-filled). Entered on the Declarer form's Opening Goods section ("Exchange rate
  (optional)", FC/$ — one figure for the set, stored per line), validated server-side in
  `parseDeclarerOpeningStockLines` (finite > 0 or empty), saved by the full-replace upsert, shown on
  the declarer detail and the stock audit trail, prefilled only from the saved record (never today's
  company rate). The reader puts it on the opening line of the pool, so an opening line WITH a rate
  joins the other-currency weighted conversion like a purchase line; WITHOUT one the pool's
  other-currency value is unavailable ("—") while its native value stands.
  **RESOLVED 2026-11-17 (owner decision) — one Declarer Stock valuation everywhere.** Inventory → Declarer Stock, the Declarer Stock Report
  (`declarerStockTable`) and the General Report's "Declarer Stock" row (`getManagementSummary().declarerStock`) now ALL read
  `getDeclarerStockByDeclarer()` → `group.valueIn[currency]` (FIFO layers; other-currency amounts at each layer's OWN saved purchase / opening
  rate; complete declarers only). `getAllDeclarerStockRows`' company-rate `totalValueCdf/Usd` no longer feeds any report. A declarer whose stock has
  no saved rate into a currency is left out of THAT currency's total (Inventory and Report show "—"); the General Report names that declarer's native
  CDF stock under "unconverted CDF" (reason: no stored rate) and the net-worth Variance is the sum of the displayed rows, so it stays arithmetically
  consistent. Intentional differences that remain: (1) the Dashboard "Inventory Position" shows NATIVE per-currency totals (no cross-currency
  conversion) — not a valuation; (2) the Central Stock Report keeps its own convention. The historical note below is kept for the record.
  **Report audit (2026-10-19) — Owner decision pending:** the Declarer Stock Report
  (`declarerStockTable`, lib/reports.ts: "Stock Value USD / Stock Value CDF") and the General Report's
  "Declarer Stock" line (`getManagementSummary` → `getAllDeclarerStockRows().totalValueCdf/Usd`) sum each
  row's `stockValueUsd/stockValueCdf` — exact in the pool currency, the OTHER currency at the CURRENT
  company rate (the 2026-09-18 "both currencies" convention, explicitly documented in code as a display
  convention). The Central Stock Report's USD/CDF columns use the same company-rate convention. The
  owner's purchase-rate rule was stated for the Declarer Stock table; whether the two reports (and, for
  consistency, the Central Stock report columns) should move to transaction-level rates — which would
  also make some report cells "unavailable" where a pool line has no recorded rate — is NOT settled by
  existing requirements, code or tests, so their calculations were left unchanged. Both totals were
  reconciled to the rows they sum (tests/declarerOpeningGoodsRate.test.ts).
- **Stock-protection errors standardized · Opening Goods reductions guarded · Product deletion
  (2026-10-19):** guarded by tests/stockProtectionDeletion.test.ts (real DB) + stockGuardMessages
  unit tests. (1) ONE wording whenever a change would take Declarer Stock negative —
  `declarerStockNegativeMessage` (lib/stockGuardMessages.ts): "Cannot save this change — {product}
  would go negative in Declarer Stock (available: {available}, this change would remove {removing}).
  Some of this purchase's stock has likely already been dispatched to Central Stock." — quantities
  formatted like the Central guard's (whole numbers bare, decimals to 2 places), EVERY affected
  product reported (one sentence per product, newline-separated; dialogs render `pre-line`), values
  always the server's. Built by `checkDeclarerStockReduction` (lib/distribution.ts), which
  `checkPurchaseStockReduction` (Supplier Purchase void = "Delete purchase", and edit) now calls, and
  which `saveDeclarerOpeningStock` (create/updateDeclarer) calls too — Opening Goods is Declarer Stock,
  so removing or shrinking a line is a reduction and was previously unguarded; the guard runs inside
  LOCK.DECLARER_STOCK and `updateDeclarer` saves Opening Goods FIRST so a refusal changes nothing.
  Purchase void/edit now hold LOCK.DECLARER_STOCK for every declarer involved (sorted) BEFORE
  LOCK.WAREHOUSE_STOCK (which stays the last lock taken), so they cannot race a Declarer Dispatch
  approval past the guard. The shared delete dialog, the purchase form and toasts wrap the full text
  (no truncating style existed; `pre-line` + `overflow-wrap:anywhere` make multi-line messages
  explicit). Not changed: `deleteSupplierPurchase` (only an already-voided purchase, already out of
  stock), `deleteDeclarer` (refused while any purchase/payment/dispatch/opening goods exist),
  dispatch delete/unapprove (they INCREASE Declarer Stock). (2) Product deletion: a product is
  referenced by 13 tables (3 of them `onDelete: Cascade` — StockReceipt, BranchPrice,
  DistributionLine), so `deleteProduct` (products:delete, own password, audited) hard-deletes ONLY a
  product nothing references and with no opening quantity — the delete is itself conditioned on every
  relation being empty (`deleteMany … none: {}`) and a P2003 is translated, never cascaded. Any other
  product is protected: `getProductDeletionPreview` lists what references it with counts and
  `DeleteProductButton` (Products table and Central Stock rows) offers the existing lifecycle
  alternative, `setProductStatus(id, "Inactive")` (products:edit, audited). No new lifecycle
  mechanism; costing, valuation and history untouched.
- **Declarer Dispatch driver details simplified (2026-10-09):** the form shows Driver /
  Transporter and the chosen driver's read-only Phone No. only — the separate Driver Name display
  and the Advance / Advance currency inputs are gone. The selected Driver record is the single
  source of the driver's details (`resolveDeclarerDispatchDriver` still snapshots name and phone
  onto the dispatch server-side). No schema change: `advanceAmount` / `advanceCurrency` stay,
  historical advances still show on the saved dispatch's detail and print, and an update that
  omits the advance leaves the stored value untouched (tests/declarerDispatchDriverDetailsSimplified.test.ts).
- **Central Stock OUT valuation rule (audited 2026-10-08):** once goods are in Central Stock,
  every outflow — Branch Goods Dispatch, Customer Sale, Supplier Goods Settlement — leaves at the
  CURRENT Central carrying cost: the event loader pushes each OUT with a negative quantity and no
  cost, and the one engine values it at the running moving average at that date (a Set New Price
  resets that average). Branch Goods Dispatch additionally snapshots that carrying cost onto its
  lines at approval (`getCentralCarryingUnitCosts`, under `LOCK.WAREHOUSE_STOCK`) for Branch
  Stock. Branch Goods Settlement is a RETURN (Central IN at the accepted unit value — the
  established incoming rule) and never takes stock out of Central. Transaction prices (dispatch
  unit price, selling price, settlement unit value — defaulting to the last purchase price by
  the 2026-09-22 decision) are receivable/payable figures and never enter Central's valuation.
  Guarded by tests/centralStockOutCostSource.test.ts.
- **Set New Price (2026-10-07):** a deliberate inventory price change on a Central Stock row or
  a declarer's stock row is ONE additive, dated `StockPriceChange` row (`lib/stockPriceChange.ts`
  is the only writer; `setStockPrice` in `app/actions.ts` wraps it with inventory "edit", audit
  and revalidation). Central Stock (`declarerId` null): `getCentralStockCostEvents` emits a
  quantity-0 `reprice` event and the ONE moving-average engine (`lib/stockCosting.ts`) sets the
  running price to it in business-date order — units on hand are carried at the new price, later
  receipts blend against it through the unchanged Central Stock Price formula, outflows leave at
  it; the goods/dispatch-transport breakdown restarts (transport portion 0). Declarer Stock: the
  declarer+product pool restarts at the change — the stock on hand at that moment (server-read
  under `LOCK.DECLARER_STOCK`) re-enters at the new price like an Opening Goods line and only
  purchases recorded after it join the average; `getDeclarerAverageLandedPurchaseCost` is
  untouched. The currency is the pool's own (Central: the product's catalog currency; declarer:
  the pool currency) — shown, never chosen, never converted; the company rate is captured for the
  other currency's display. Guards: price must be > 0; the server re-reads the current price
  under the stock lock and refuses a stale dialog (`STALE_PRICE_ERROR`), a no-op and a duplicate
  submission. Never touches `Product.baseCost` (still the catalog fallback for opening
  quantities and costless inflows), any purchase, dispatch, movement, balance or cash figure. A
  wrong price is corrected by setting another one. Guarded by tests/setStockPrice.test.ts.
  Edit Product's price field (formerly "Base cost (Head Office)") is now "Set New Price": it
  shows the current Central Stock price and, when changed, `updateProduct` runs the same
  `setStockPrice` operation BEFORE the metadata write (a refused price saves nothing); it never
  writes `Product.baseCost` any more (only `createProduct` sets the catalog base cost). A
  name/category/barcode edit never touches the price (tests/productEditSetNewPrice.test.ts).
  The Product Transaction History (`getProductTransactionHistoryPage`) lists each committed
  change as a "Set New Price" event — previous → new price in the stored currency, "N on hand",
  Central Stock or "Declarer — name", reason, user — with quantity 0 and no value, so it never
  enters a total (tests/setStockPriceHistory.test.ts).
- **Customer Sales deduct Central Stock (2026-10-07):** a Customer Sale is the Central Stock →
  Customer OUT leg through the SAME canonical architecture as the other stock-out workflows:
  `getWarehouseStockMaps`' `customerSaleOut` bucket (quantity) and `getCentralStockCostEvents`'
  "customer sale (out)" event (moving-average valuation, costless outflow — the selling price
  never enters), both read LIVE from `CustomerSaleLine` while `CustomerSale.voidedAt` is null and
  `stockAccounted` is true (never a second movement row). A sale is live on creation (no
  draft/approval state), so `createCustomerSale` / `updateCustomerSale` run
  `checkCentralStockAvailability` inside the write transaction under `LOCK.WAREHOUSE_STOCK` on
  the Central Branch (`CREATE_DEDUP` first on create); an edit releases the sale's OWN current
  lines before the check (`release` option) so only the final saved quantities ever count.
  Voiding releases the units by the same switch that reverses the receivable; nothing is written
  to stock, so retries can never deduct twice. `stockAccounted` defaults to false: every sale
  saved before this change stays a purely financial record and is never backfilled. A free-text
  (non-catalogue) product line cannot be sold — it has no Central Stock. The sale form shows
  "Available: N" per product through `lib/centralStockLineCheck.ts` (courtesy; the server is the
  rule). Customer balances (`foldCustomerBalance`) read no stock figure and are unchanged.
  Guarded by tests/customerSaleCentralStock.test.ts.
- **Saved Declarer Dispatch shows Goods Value / Transport / Dispatch Total (2026-10-07):** the
  list (/inventory/declarer-dispatch), the View modal and the print document all read ONE
  presentation read model, `lib/declarerDispatchTotals.ts` — Goods = Σ quantity × stored
  `unitCost` per snapshotted line currency; Transport = Σ `DeclarerDispatchLine.transportCost`
  in the currency of the dispatch's one line-allocated Transport payable (the same amount
  `syncLineTransport` keeps on that payable and `getCentralStockCostEvents` capitalises); Total =
  goods + transport with each line's transport expressed in that line's currency through
  `transportInCurrency` at `DeclarerDispatch.exchangeRate` (captured at approval), falling back to
  the current company rate only for a legacy dispatch with no captured rate — exactly Central
  Stock's rule, so the saved dispatch and Central Stock reconcile. No rate → the Total is "—" with
  a reason, the transport still shown as recorded. "Dispatch Total" is the TRANSACTION value
  (goods + the dispatch's transport); Central Stock's Landed Unit Cost / Landed Stock Value stay
  its own inventory presentation. Read-only: nothing here writes, posts or re-values. Guarded by
  tests/declarerDispatchTransportDisplay.test.ts (pure + real-database reconciliation).
- **Declarer → Central transport costing (2026-10-07):** a Declarer Dispatch line enters Central
  Stock at its snapshotted landed cost (supplier price + declaration fee + purchase transport)
  plus the dispatch's own transport ÷ quantity — each component exactly once
  (`getCentralStockCostEvents`). Any conversion that needs (transport in another currency than
  the landed cost, or landed cost in another currency than the product's catalog currency) uses
  `DeclarerDispatch.exchangeRate`, the company rate captured by `approveDeclarerDispatch` at
  approval; a dispatch approved before that column existed keeps the current-rate fallback.
  Approval is refused when such a conversion is needed and no company rate is configured —
  never a silent 0 contribution. The 27-Sep "africa" snapshot (pre-transport landed cost) is a
  separate, unchanged historical issue.
- **Branch Stock carrying value (owner decision, 2026-10-07):** inventory value moves with the
  goods. `approveBranchGoodsDispatch` snapshots the Central Stock carrying unit cost (the canonical
  moving-average reader, `getCentralCarryingUnitCosts`) onto each line
  (`BranchGoodsDispatchLine.inventoryUnitCost` / `inventoryCostCurrency`) inside the same
  WAREHOUSE_STOCK-locked transaction as the availability gate; `getBranchStockRowsForBranches`
  values branch stock at those snapshots through `lib/branchStockValuation.ts` (quantity-weighted
  over the costed pool, per currency) — never `Product.baseCost` (kept on the row as `baseCost`
  only for the Branch Goods Settlement default) and never the dispatch `unitPrice` (the branch's
  receivable — Branch Balance unchanged). Units with no snapshot (every line approved before the
  column existed, stock received straight at a branch, positive adjustments) are reported as
  `uncostedQuantity`, never valued at an invented figure; historical rows are never backfilled.
  Known separate historical inventory-cost issue — not changed: the 27-Sep "africa" Declarer
  Dispatch snapshot (2,000 instead of 2,100) predates purchase transport in landed cost.
- **Central Stock availability gate (owner decision, 2026-10-07):** a Branch Goods Dispatch
  (Central → branch), Supplier Goods Settlement (Central → supplier) or Customer Sale (Central →
  customer; create/edit, see above) is refused — on create, edit AND approve — unless every product is a catalogue product with 0 < requested ≤ the
  canonical Central Stock quantity (`checkCentralStockAvailability`, `lib/distribution.ts`,
  over `centralStockQuantity`). The check runs inside the same transaction as the write, under
  `LOCK.WAREHOUSE_STOCK` on the Central Branch, so concurrent requests cannot both consume the
  same units and Central Stock can never go negative through these two workflows. Errors carry
  the exact figures ("Insufficient central stock. Available: 10 bags. Requested: 15 bags."). The
  forms show "Available: N" per line (`lib/centralStockLineCheck.ts`) — courtesy only. Declarer
  Dispatch (Declarer Stock) and Branch Goods Settlement (Branch Stock → Central) are unchanged.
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

### FARAJ OS BUSINESS DATE RULE (permanent — 2026-10-05)

All business-calendar operations use **Africa/Lubumbashi** (the configured company timezone,
CAT, UTC+2). The browser's timezone and the server's timezone must never determine the business
date. Between 00:00 and 01:59 CAT the UTC calendar day is still *yesterday* — every date bug this
system has had lives in that two-hour window.

- **Date-only values stay date-only.** A transaction date is a calendar date the user chose
  (past or future): `parseBusinessDate("YYYY-MM-DD")` in, `fmtDate` / `fmtDateInput` out. It is
  never an instant and is never timezone-converted. Never store `new Date()` in a `date` column.
- **Stored timestamps are converted to the business timezone** for display and filtering:
  `formatLocalDate/Time/DateTime(x, tz)`, `businessDateOfInstant(x, tz)`, `civilTimeInZone(x, tz)`;
  a From/To filter over a `*At` column is `startOfDayInZone(from, tz)` … `endOfDayInZone(to, tz)`.
- **"Today"** is `todayInZone(tz)` (string, form defaults — `tz` passed down as a prop),
  `businessTodayInZone(tz)` / `startOfToday(tz)` (business-date value, Dashboard and report
  ranges), `formatLocalDateStamp(tz)` (file names). The Dashboard is the reference; nothing else
  may compute its own.
- **Never** `fmtDate` / `fmtDateInput` on `new Date()` or on a `*At` column, `getFullYear` /
  `getMonth` / `getDate` / `getHours`, `setMonth` / `setDate`, `toISOString().slice(…)`, or
  `parseBusinessDate` bounds on a timestamp.
- **All new modules and forms use these utilities.** Do not write a module-specific business-date
  helper; add to `lib/timezone.ts` or `lib/businessDate.ts` if something is missing.

### BUSINESS DATE STANDARD — MANDATORY FOR ALL FORMS (2026-10-05)

**Every new Faraj OS form that creates a business transaction and needs a default current date
MUST use the canonical Africa/Lubumbashi business-date utility. Forms must never calculate the
business date independently.**

| Situation | Rule | How |
|---|---|---|
| A NEW record that defaults to today | the canonical current business date | `useState(todayInZone(tz))` — `tz` is a **required** prop, resolved on the server with `getConfiguredTimezone()` |
| An EDIT form | the stored transaction date, never today | `useState(record?.date ?? todayInZone(tz))` — stored first |
| A date the user selects | unchanged, past or future | sent as `YYYY-MM-DD`, stored with `parseBusinessDate(input.date)` |
| A date-only value | never a UTC timestamp to be converted | read back with `fmtDateInput` / `fmtDate` (UTC getters on a UTC-midnight value) |
| A timestamp (`createdAt`, `approvedAt`…) | an instant, never a business date | `formatLocalDate(x, tz)` / `businessDateOfInstant(x, tz)` |
| Report From / To defaults | business-date boundaries | server: `todayInZone(tz)`; client presets: `ReportToolbar.presetRange(…, tz)` |
| A missing timezone | an error, never a fallback | no `tz ?? "UTC"`, no literal zone |

The browser's timezone and the server's timezone must never determine a business date. No
`new Date()`, `Date.now()`, `getFullYear/getMonth/getDate`, `getUTC*`, `toISOString().slice`, or a
hand-built `YYYY-MM-DD` in a form. No form-local date helper.

Enforced by `tests/formBusinessDateAudit.test.ts`: it **discovers** every file with a date input
(61 at the time of writing: 32 forms, 29 date-range filters) and fails until a new one is added to
its `FORM_AUDIT` table with its date source; checks each classification against the source; and
runs one date through form → action → database → list → edit form → report, at midday and at
00:30 CAT.

Enforced, not just documented: `scripts/dateTimeAudit.ts` (run by CI as `npm run audit:datetime`,
fails on any hit) knows each of those patterns, and `tests/businessDateCanonical.test.ts` pins the
00:30 CAT case (UTC 04 Oct 22:30 → business date 05 Oct) for today, form defaults, ranges, the
Audit Log and reminders. A line that is deliberately different carries
`// datetime-audit: reviewed — <why>` where it is written.

Known mixed column: `StockMovement.date` holds a UTC-midnight business date for receipts,
dispatches and settlements, and the *instant* for a manual stock adjustment (its duplicate guard
needs the instant; the model has no `createdAt`). Read it only through
`storedDateToBusinessDate(d, tz)` or a zoned range.

### FUTURE TRANSACTION DATE POLICY (permanent — 2026-10-05)

**An actual transaction cannot be dated after the current business date** (Africa/Lubumbashi).
It has not happened yet, and a future-dated row is counted by the live balances at once while the
cash window and every report (which stop at today) leave it out until its date arrives — the two
then disagree (the cause of an earlier production cash difference; see `getCanonicalCashWindow`).

**Blocked** — the `date` of: Purchase, Goods Receipt, Supplier Payment / Receive Cash, Supplier
Goods Settlement, Declarer Payment, Declarer Dispatch, Transport, Transport Payment, Sale, Customer
Payment, Expense Settlement / General Expense, Branch Expense record, Branch Goods Dispatch, Branch
Goods Settlement, Branch Payment, Give Cash, Branch-to-Branch Payment, Currency Conversion. Create
and update, 32 server actions.

**Allowed, on purpose** — never add the check to these:

| Date | Why a future value is legitimate |
|---|---|
| Opening balance effective date (cash, supplier, customer, declarer, driver, branch, branch goods, expense, transport; declarer opening stock) | the day an opening comes into force; `lib/openingEligibility.ts` counts it only once in force |
| Purchase **due date**, Declarer Dispatch **arrival date** | describe the future by nature |
| Task due / reminder dates, Goal start / target dates | scheduling and planning |
| Inventory valuation "period ending" | the label of a period that may still be running |
| Report and list From / To filters | a filter stores nothing |
| Stock adjustment | takes no date — the server stamps the moment it is made |

- **Server-side.** `futureTransactionDateError(input.date)` (`lib/futureDatePolicy.ts`) is the
  first thing each action does after its permission check, before any read or write. The date
  picker's `max={todayInZone(tz)}` is a convenience only.
- **Calendar-date comparison** of `YYYY-MM-DD` strings against `todayInZone(configured tz)` — never
  an instant, the server clock, the browser clock or the UTC day.
- **Message:** "Transaction date cannot be in the future. Current business date is 05 Oct 2026."
  The chosen date is never replaced; the user corrects it and the form keeps every other field.
- **Edit forms** show the stored date. An update passes `{ model, id }`: a record that already has
  a future date can be edited with that date left alone, or moved to today or earlier, but not to
  another future date.
- **Existing future-dated records are never rewritten.** They keep displaying their stored date;
  the cash window still excludes them until that date arrives.
- A **new** date-bearing action must be listed in `tests/futureDatePolicy.test.ts` as GUARDED or
  ALLOWED (with its reason) — the test fails otherwise. This is not a blanket rule and must not
  become one.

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

- **2026-11-02 — Five-item request (Branch edit-before-approval, Declarer Stock Adjustment, mixed-currency statements; Expense/Transport figures awaiting production evidence).**
  (3) *Branches:* a pending **Branch-to-Branch Payment** can now be edited (`updateBranchToBranchPayment`: branches:edit, access to old and new branches, version + pending + unlocked compare-and-set, audited before/after; approval then applies the edited figures once). **Branch Give Cash gained the Branch Payment approval lifecycle** (owner decision): columns `version/status/locked/approvedById/approvedAt` (migration `20261102090000_branch_cash_given_approval`, defaults = historical state, so every existing row stays approved + locked and nothing moves); new records are pending (no balance / Available Cash / Cash Flow / statement effect), editable, deletable; `approveBranchCashGiven` (branches:approve) books the effect and the charges expense once, `unapproveBranchCashGiven` (branches:edit) reverses both, delete needs unapprove first. Every reader (the three balance folds, `getBranchCashGivenTotal`, the cash ledger, branch statements, goods ledger, reconcile scripts) counts approved rows only. Branch Goods Dispatch / Goods Settlement / Branch Payment / Daily Report already had edit-while-pending and are unchanged.
  (4) *Declarer Stock Adjustment:* new table `DeclarerStockAdjustment` (migration `20261102100000_declarer_stock_adjustment`, additive) — signed quantity, reason (fixed list in `lib/declarerStockAdjustment.ts`), notes, business date, quantity before/after, creator; immediate (owner decision), inventory:edit, two-step confirmation in the form, immutable (corrected by an opposite adjustment), refused when it would take the declarer's stock below zero (checked under `LOCK.DECLARER_STOCK`), future dates refused. `getDeclarerStockMap` adds the adjustments, so every Declarer Stock screen, the dispatch availability check and valuation (quantity × the UNCHANGED Declarer Unit Cost) follow; no purchase, payment, expense, cash, Central Stock or price record is touched. History: `/inventory/declarer-adjustments` + the per-product Declarer Stock detail dialog. A declarer/product with adjustments cannot be hard-deleted; the System Reset clears them with the other stock history.
  (5) *Statements:* a Supplier purchase's and a Customer sale's cross-currency **equivalent** rows are now split per product (product, quantity, converted unit value at the transaction's own stored rate) exactly like Branch dispatches — balances unchanged. Every ledger row gained **Original Amount** (the transaction's own currency and amount); Equivalent now always means "the amount in the currency it was NOT recorded in"; a transaction with **no stored rate** is listed in the other currency's statement with its original figures, converted columns "—" and a "no recorded rate" note instead of vanishing (no rate is ever invented). On-screen table, Summary view, PDF, Excel and CSV all read the same `LedgerRow` (11 columns). Tests: `tests/statementMixedCurrency.test.ts`.
  (1)(2) *Expense / Transport report figures:* not reproducible locally (all reconcile); owner will run `scripts/reconcile-transport-ledger.ts`, `scripts/diagnoseTransportCases.ts` and `scripts/reconcile-expenses.ts` in the Render Shell — fix from that evidence.

- **2026-10-30 — Net-balance release verification.** `tests/transportNetBalanceParity.test.ts` pins one driver outstanding (positive / zero / negative, CDF and USD, pending ignored) across Drivers List, Driver Profile, Pay Transport, Transport Report rows + totals, Saved Transport Payment records, Transporter Statement, company balance, Dashboard and General Report against an independent raw-row oracle. `scripts/reconcile-transport-ledger.ts` (read-only, source-pinned) now prints DISCREPANCIES (L1–L8) apart from INFORMATIONAL (I1 legitimate driver credits, I2 old-vs-new balance per driver/currency with the reason) and supports `--json`; run it in the Render Shell BEFORE deploying to see exactly which drivers move. Duplicate-obligation database constraint: NOT added — partial-unique-index proposal and its pre-check are in `docs/proposals/transport-one-line-obligation-per-source.sql` (outside the migrations folder); ship it only if production's L1 check is empty. The Transporter Statement is an obligation-level, name-based ledger (no driver opening balance, no Other payments); its closing + driver opening − Other = the driver's net, as the parity test asserts.

- **2026-10-30 — Transport / driver outstanding is a TRUE NET BALANCE (owner decision; reverses the 2026-10-29 "Other excess is owed to the driver" rule).** `Outstanding = approved Declarer-Dispatch transport obligations (+ the driver's opening balance) − approved Transport payments − ALL approved "Other" driver payments (the full amount)`; positive = owed to the driver, zero = settled, NEGATIVE = overpaid (driver credit) and never capped at zero. Per driver and per currency, USD and CDF independent. An Other payment was previously split into `applied` (reduced the balance) and `excess` (ADDED back as "owed to the driver"); now both parts are subtracted (`applyDriverOpeningBalance`, `foldTransportTotals`, `driverOutstandingIn`, the Transport Report's Paid total and subtitle), so the same payment is counted once and the excess makes the balance negative instead of positive. The stored split (`appliedToOutstanding`/`excessOwed`, always summing to the amount) is kept for audit/history only — no data migration, existing approved payments simply read under the new rule; the exposed field `owedToDriver`/`owedToDrivers` became the informational `otherBeyondOwed`. Removed the approval-time guard that refused an obligation payment after an Other payment (it protected the old double-deduction; under the net rule every payment is simply subtracted once). Unchanged: each obligation's own payment cap (a single obligation cannot be paid beyond its amount — overpayment arises through Other payments), approved-dispatch-only obligations, per-driver/currency matching, pending/unapproved payments moving nothing, locks and idempotency. UI wording: Drivers List / Pay Transport / Driver Profile / Saved Payments say "overpaid — driver credit". Tests: `tests/transportLedgerAudit.test.ts` (last test), updated `driverOtherPayment`/`transportReconciliation`. Read-only history check: `scripts/reconcile-transport-ledger.ts` L7 uses the net formula.

- **2026-10-30 — Transport ledger audit: two real races closed, no accounting change.** Re-trace of Dispatch → obligation → payment → driver outstanding → reports found the relationships sound (one line-allocated obligation per source, payments capped per obligation and currency, only approved payments and approved dispatches count, double approval a compare-and-set, "Other" excess recorded as owed to the driver — unchanged owner decision). Two concurrency gaps fixed without a migration: (1) `syncLineTransport` now takes a per-source advisory lock, so simultaneous saves can no longer create two line-allocated obligations (an obligation counted twice); (2) `approveTransportPayment` re-judges the payment's currency and the source dispatch's status INSIDE its lock (dispatch row read FOR SHARE) and `unapproveDeclarerDispatch` re-counts approved payments after locking the dispatch row, so a payment approval racing a dispatch unapprove can never leave an approved payment on a no-longer-counted obligation. Read-only historical check: `scripts/reconcile-transport-ledger.ts` (L1–L8; complements `reconcile-transport-history.ts`) — run it against production in Render Shell to list affected records; nothing is ever auto-repaired. Tests: `tests/transportLedgerAudit.test.ts`.

- **2026-10-30 — Cash Flow first row is always "Opening Balance (Balance Brought Forward)", dated the selected From date.** Every date-bounded `getCashLedger` call emits exactly one such row first (constant `CASH_BF_LABEL`, lib/cashReportLabels.ts), even when the balance is zero, so table/summary/PDF/Excel/CSV/print agree. Unscoped: From before the stored Opening Cash Balance's effective date → opening amount + all eligible approved transactions before From; From == effective date → exactly the stored amount (no separate "Opening Cash Balance" movement row); From after → everything since it. The stored effective date is the books' start, never the period's date. Scoped (branch/supplier) books carry only their own earlier rows. Nothing hardcoded; dates are the user's.

- **2026-10-30 — Cash Flow opening for periods starting before the Opening Cash Balance's effective date is ROLLED BACK, not added to (supersedes the "start of the books" add-forward and the clamp).** The stored Opening Cash Balance is the actual cash on its effective date and already includes everything earlier, so earlier transactions are never added on top. A period starting earlier keeps its own From; opening = stored − net(eligible transactions in [From, effective date)) per currency (`getCashLedger`, internal `backCalc` rows-only call); From == effective date → exactly the stored amount; From after → stored + eligible movements since. Closing therefore equals the Available Cash basis. If the stored effective date is only an entry date, correct it.

- **[SUPERSEDED by the roll-back entry above — the clamp described here is gone] Cash Flow opening balance — second root cause fixed (2026-10-30).** The earlier "Balance brought forward" carry (periods starting AFTER the Opening Cash Balance) was correct, but a period starting BEFORE the Opening Cash Balance's effective date still added the earlier transactions on top of that balance (it already stands for everything before it), so such a report closed on a figure that disagreed with Available Cash (local reproduction: 22,045,500 CDF vs 997,500). `getCashLedger` (lib/metrics.ts) now clamps an unscoped period's start up to the Opening Cash Balance's effective date, so every start date — before, on or after it — opens correctly and closes on the same balance as the canonical window. A call with no start at all, and branch/supplier-scoped books (no opening row), are unchanged. Tests: tests/cashFlowOpeningFloor.test.ts (creates a [test] Opening Cash Balance only if the database has none).

- **Expense consistency audit (2026-10-30).** Finding: the Expenses Report's "Opening Balance" was ONLY the stored `ExpenseOpeningBalance` row — approved expenses dated before the period were in neither Opening nor Period, so Ending was not the category's real balance for any period starting after the first expense, differed from the Finance → Expenses statement (which carries history forward) and from Manage Categories, and the default 3-year window silently dropped older expenses. Locally the stored openings are 0, so Period = Ending; production, which has stored openings, shows Ending = Opening + Period (by design). Fix: `getExpenseCategoryBalances(…, { rollForward: true })` (used by the Reports Center report only) folds every APPROVED expense dated before `from` into the Opening, signed by the same direction rule, so each expense is in exactly one of Opening / Period and every start date closes on the same balance (= the statement's current balance; = Manage Categories when the period reaches today; the default window now loses nothing). The default (no rollForward) is unchanged for other callers. Documented, NOT changed (owner decisions): the dashboard / Expenses-page KPI "Total Expenses" is GROSS approved spend (every approved expense adds) while the reports are SIGNED (settlement and Decrease subtract), so they differ by 2 × those amounts by design; an expense dated before its category's stored opening balance's effective date is still added on top of that opening (possible double count if the opening already covers it). New read-only `scripts/reconcile-expenses.ts` (also safe on Render: SELECTs only) reconciles raw records ↔ KPI ↔ Expenses Report (all history + default window) ↔ Manage Categories ↔ cash ledger ↔ payment-charge expenses and lists the explaining rows. Tests: tests/expenseConsistencyAudit.test.ts.

- **Expenses Report = Expense Category Balances only (2026-10-30, owner request).** The Reports Center's Expenses Report (slug `company-expense`) no longer has the per-expense transaction table or its TOTAL (APPROVED) row — on screen, print, PDF, Excel/CSV and the history snapshot. `companyExpenseTable` (lib/reports.ts) now returns the Expense Category Balances table (Opening + Period Activity = Ending, per category / branch / currency; same `getExpenseCategoryBalances` fold with the Reports' direction rule, its own Total row kept, CDF/USD separate) with the heading in `ReportTable.tableCaption` (screen, print and PDF; Excel/CSV carry the columns and Total row). The currency filter now narrows these rows to that currency; the status filter has no effect (balances are approved-only). Expense records, the Expenses statement report (Finance → Expenses → Expenses Report) and every accounting calculation are untouched. Tests: tests/expensesReportCategoryBalancesOnly.test.ts; the report assertions in expenseIntegration / generalExpense / crossModuleIntegration now read the balance table.

- **Payment charges (2026-10-30).** Every OUTGOING payment form — Supplier payment (not Receive Cash), Declarer payment, Transport payment (Pay Transport obligation + the row-level Pay form) and the Pay Transport "Other" driver payment (+ its edit form) — has an optional **Charges** field (shared `PaymentChargesField`; default 0; placeholder "Enter transaction charges"; in the payment's own currency — a choice only for a CDF+USD payment; shows payment + charges = total cash out before saving). Stored on the payment (`charges`, `chargesCurrency`, additive migration `20261030090000_payment_charges`); validation in `lib/paymentChargesMath.ts` (negative/NaN/absurd/wrong-currency refused, never converted). ACCOUNTING (`lib/paymentCharges.ts`, the one implementation): at APPROVAL, inside the payment's own transaction, the charges become ONE linked, already-approved General Expense in the "Operating Expenses" (from 2026-11-17; previously "Bank & Transaction Charges" — historical rows move only via scripts/reclassifyPaymentCharges.ts, dry-run by default) category (`CompanyExpense.sourceType/sourceId`, UNIQUE → no retry can create a second; date, currency, branch, method and reference come from the payment). That expense row IS the cash outflow (the ledger already folds approved general expenses), so cash falls by payment + charges exactly once, the charge is its own Cash Flow line, and it appears in Manage Expenses, the Expenses Report, Manage Categories and the General Report with no separate path to double count. Draft/pending payments create nothing. UNAPPROVE cancels the expense (history kept; counts nowhere); re-approving reuses the same row; editing charges to 0 leaves nothing counting. The Expenses screens refuse to unapprove/delete a payment-managed expense (reverse the payment instead). The principal payment, balances, allocation and approval rules are unchanged; Available Cash may still go negative (existing rule — no insufficient-cash blocking). ALSO on every Branches payment form (2026-10-30, same day): Branch Payment received (new + edit; booked at its approval), Give Cash (effective immediately, so its charges are booked when it is saved and cancelled when it is deleted) and Branch-to-Branch transfer (the transfer keeps its no-cash-effect rule; only the fee is a cost, booked at approval) — migration `20261030100000_branch_payment_charges`. NOT covered (documented): Receive Cash and customer payments (money in). Tests: tests/paymentCharges.test.ts.

- **Full-system audit (2026-10-29/30).** Browser crawl of every static route as all 8 roles (desktop; 3 roles also at iPhone 13 width), per-role page-gate check against `hasPermission`, read-only reconciliation scripts, and the cross-module workflow test. Two defects fixed: (1) Tasks & Reminders crashed for every branch-RESTRICTED user — `getManagementSuggestions` filtered the Branch model with `branchWhere` (`branchId` column) instead of `branchIdWhere` (`id`); (2) the same function suggested the company's worst supplier balance to anyone with `tasks:view`, including users who cannot open Suppliers — now gated on `suppliers:view`. Tests: tests/tasksSuggestionsBranchRestricted.test.ts. Test hygiene: tests/driverOtherPayment.test.ts now deletes its dispatch's transport before the dispatch (an early failure used to leave an orphan, counted obligation).

- **Central Stock USD view no longer drops dispatch-sourced stock (2026-10-30).** Root cause: `getCentralStockCostEvents` valued a Declarer Dispatch in the other currency only at `DeclarerDispatch.exchangeRate`, which approval captures only when it needs a conversion — a CDF dispatch of a CDF product never captured one — so every such product was flagged `rateGapUsd` and shown as "—" (the table kept every row, but most USD values vanished), even though the goods were bought through a Declarer purchase that recorded its rate. Fix: a dispatch with no rate of its own now uses the rate IMPLIED by its source — the declarer's recorded purchase / Opening Goods / Set-New-Price rates for that product, each line at its own rate and aggregated exactly as Declarer Stock does (`lib/centralSourceRate.ts`, reusing `landedCostInOtherCurrency`; value-weighted, never today's rate). Any source line without a usable rate keeps the value "—" (e.g. a Central Set New Price saved without a rate). Rows, quantities and statuses were never currency-dependent and still aren't; Declarer Stock code is unchanged. Test: tests/centralStockSourceRate.test.ts.

- **Integration audit (2026-10-29).** One workflow traced through every subsystem with the real actions (tests/crossModuleIntegration.test.ts): Declarer purchase → pending dispatch + line transport (moves nothing: Central/Declarer Stock, driver, transport rows/report/balance, cash, General Report) → approval (Central +, Declarer −, one obligation everywhere, audited, retry rejected, permission-denied changes nothing) → transport payment pending/approved (driver, report, company balance, cash ledger exactly one row, no double deduction) → General/Settlement expense draft → submitted → approved (Expenses records, Manage Categories, Expenses Report Current bal, General Report row at each expense's own rate, cash ledger: general = outflow, settlement = none) → Cash Flow for six start dates (opening + net = closing, identical closing). One defect found and fixed: deleting an UNAPPROVED dispatch whose hidden transport carried a pending payment left that transport behind as an unlinked, counted obligation; `deleteDeclarerDispatch` now removes the dispatch's transports and their pending payments, and refuses over an approved payment.

- **Cash Flow Report: a period opens with the balance before its start date (2026-10-29).** `getCashLedger` (lib/metrics.ts) used to start a custom period's running balance at 0, so picking e.g. 10 Oct dropped everything accumulated earlier. With a `from`, it now prepends a "Balance brought forward" row whose balance is the closing balance of the SAME ledger over [book start, from) — book start = the Opening Cash Balance's effective date (none for a branch/supplier-scoped ledger) — so every eligible approved transaction before the start counts, a transaction dated ON the start day counts once (in the period), the end date stays exclusive, and opening + inflows − outflows = closing whichever start date is chosen. Same approval/exclusion rules and Africa/Lubumbashi business dates (the carry is the unchanged ledger code run on an earlier window). The canonical window (Available Cash) is untouched; the custom-period note now says the opening is brought forward. Tests: tests/cashFlowOpeningBalance.test.ts.

- **Manage Categories shows a Balance, not a bill count (2026-10-29).** Expenses → Manage Categories' "Expenses" column (number of expenses) is now "Balance": each category's total, one line per currency (CDF/USD never added), = stored opening balance(s) + every APPROVED expense up to today, folded by `getExpenseCategoryBalances` with the Reports' direction rule (settlement and Decrease subtract), summed per category/currency by `sumCategoryBalances` (`getExpenseCategoryTotals`, lib/expenses.ts) — one pass, no joins, so nothing counts twice. `CompanyExpense` has no separate payment status; approval is what makes an expense count. A category with no balance reads 0. Delete is still gated on the real expense/opening counts. Test: tests/expenseCategoryBalanceColumn.test.ts.

- **Transport reporting reconciliation (2026-10-29).** Audit of every reader (obligation row, driver fold, Drivers List/Profile, Transport Report, `getTransportBalance` → Dashboard/General Report, cash) found the obligation/payment/driver/currency matching already sound: an obligation is created once (`syncLineTransport`), only APPROVED payments reduce it (pending ones only reserve room), payments are capped per obligation and per currency, double approval is a compare-and-set, and an "Other" overpayment is recorded as owed to the driver [SUPERSEDED 2026-10-30: now a negative balance — see the net-balance entry]. The one gap: the Transport Report's totals row subtracted only obligation payments from Cost while its Outstanding total also reflected approved Other driver payments, so Cost − Paid ≠ Outstanding on the page. Paid totals now include the approved Other amount that reduced what was owed, and the subtitle states the Other applied/owed figures. Together with the earlier approved-dispatch-only rule, nothing else changed. Test: tests/transportReconciliation.test.ts.

- **Reports Center expense balances = the Expenses page statement (2026-10-29, owner request: change the reports only).** The Expenses page's statement subtracts an Expense Settlement from its running balance (unchanged); the Reports Center's "Expense Category Balances" section added it, so the two disagreed. `getExpenseCategoryBalances` gained an off-by-default `settlementSubtracts` switch, passed only by the Reports Center's balance section (lib/reports.ts), so its Opening + Period = Ending now equals the statement's Current bal. The default fold, the Expenses page, cash and branch balances are untouched. Test: tests/expensesReport.test.ts 3g.

- **General Report Expenses reconciled to the Expenses module's records (2026-10-29).** The row was the live all-time `getApprovedCompanyExpensesTotal` (every period and branch scope ignored) with the CDF pool converted at TODAY'S rate, so it matched no figure on the Expenses page. `getGeneralReportExpenses` (lib/managementSummary.ts, via `getGeneralReportUsd(summary, scope)`) now sums the APPROVED `CompanyExpense` rows in one pass: inside the selected period (all-time when none), only the caller's branches when restricted, USD as is, CDF at the rate stored on that expense else the current company rate, else reported as unconverted. Draft/submitted/rejected/cancelled never count. Owner decision (same day, final): the row follows the reports' direction rule — the same as the Expenses page statement: a General Expense adds (unless recorded as Decrease) and an Expense Settlement (`affectsBranchBalance = true`) SUBTRACTS, each converted on its own terms. Tests: `tests/generalReportExpenses.test.ts`.

- **Pending Declarer Dispatch no longer creates a transport obligation (2026-10-29).** Stock/Central Stock/Declarer Stock already counted only APPROVED dispatches; the leak was the dispatch's `Transport` row, which counted in driver outstanding, the Transport page/report, the dashboard transport balance and "Other" driver-payment allocation from the moment the draft was saved. `getTransportPayableRows` (the one read all of those use) now applies `APPROVED_SOURCE_WHERE` (purchase-sourced and unlinked rows unchanged); `driverOutstandingIn` does the same; paying/approving a payment on a not-yet-approved dispatch's transport is refused; `deleteDeclarerDispatch` removes the dispatch's unpaid transports (they would otherwise resurface as unlinked obligations via `SetNull`); `unapproveDeclarerDispatch` is refused while an approved transport payment exists. Approval applies the effect once (status compare-and-set, unchanged). Tests: `tests/pendingDispatchEffects.test.ts`.

- **Suppliers → Transport → Pay Transport: all drivers + "Other" payments (2026-10-29).** The driver dropdown lists every Active driver (plus an Inactive one with an open obligation). The obligation list keeps the dispatched obligations unchanged and adds **Other — not linked to a dispatch**: a payment recorded in its own `DriverPayment` record (never a fabricated Transport row; migration `20261029140000_driver_other_payment`, additive). Lifecycle = every payment: saved PENDING (no balance/cash effect; editable/deletable) → APPROVED + locked → unapprove returns it to pending. At approval, inside a per-driver advisory lock, `allocateDriverPayment(outstanding, amount)` splits it: `applied` = min(amount, owed) reduces the driver's outstanding, `excess` is recorded as owed TO the driver (owner decision 2026-10-29, literal reading — note this is the opposite sign of a standard overpayment ledger); the split is stored on the row (`appliedToOutstanding`, `excessOwed`) and cleared on unapprove. Cash out = the full amount (`getTransportPaymentsTotal`, cash ledger). Driver outstanding = Opening + Transport costs − approved Transport payments − approved Other `applied`, with `owedToDriver` shown separately; company totals (`foldTransportTotals`, Transport Report unscoped view) subtract `applied` and add `excess`. Double-deduction guard: `approveTransportPayment` takes the same driver lock and refuses a payment that would push the driver's ledger below what Other already deducted. A driver with Other payment history cannot be deleted (mark Inactive). Tests: `tests/driverOtherPayment.test.ts`.

- **2026-10-29 — Central Stock: Product / Quantity / Landed Stock Value / Status, with a CDF/USD dropdown that converts at the HISTORICAL rate
  or shows "—" (owner decision, third revision).** The table keeps only those four columns (+ the existing actions cell and search); the other
  breakdown columns are gone from the table (the loader still produces them for the detail modal and reports). Own dropdown
  (`central-stock-currency`, initial = Settings `primaryCurrency`, view state only, independent of Declarer Stock's). Value in the chosen currency =
  the loader's `stockValueCdf/Usd` from the one moving-average engine, in which every inflow is already valued at ITS OWN source's recorded rate (a
  purchase's rate; the rate CAPTURED when a Declarer Dispatch entered Central Stock; a settlement's or price change's stored rate) — lots with
  different rates are converted before aggregating, never one blended rate. NEW `rateGapCdf/rateGapUsd` on `WarehouseStockRow`: set by
  `computeMovingAverageGaps` (lib/stockCosting.ts), which walks the SAME ordered events as the average and carries a per-currency flag for any
  inflow whose cost needed a conversion but had no usable recorded rate (current-rate fallback — catalog base cost, legacy dispatches with no
  captured rate, unrated price changes — or an unconvertible purchase/transport that the loader had dropped to 0): a blend containing it is
  tainted; an inflow into an emptied pool starts clean; Set New Price sets its own flag. A tainted value is shown as "—" (never today's rate), left out
  of the total, and the total says "N of M not valued in <currency>". Flag-only: no cost or stored figure changed. Quantities, rows and
  stock records never depend on the currency. Tests: tests/centralStockCurrencySelector.test.ts (pure gap walk, real loader with a deliberately wrong
  company rate present, source wiring).

- **2026-10-23 — Branch Manager: Central Stock no longer blocks recording/submitting Receive Goods (= Goods
  Dispatched); it is enforced at approval.** "Receive Goods" (branch side) and "Goods Dispatched" (Admin) are ONE
  record, BranchGoodsDispatch. For the `branch_manager` role ONLY, `createBranchGoodsDispatch` and
  `updateBranchGoodsDispatch` skip `checkCentralStockAvailability` (nothing is consumed before approval: the
  stock-out rows count only once `approved`); the Branch Manager form no longer disables Save on a shortfall (the
  line shows an informational "Available: N — must be in Central Stock before approval"). Every other role keeps
  the creation-time gate. `approveBranchGoodsDispatch` remains the decisive, server-side, lock-protected gate and now
  answers "Cannot approve this dispatch — <existing Central Stock message> Verify the product and Central Stock
  records before trying again."; a refused approval leaves the dispatch `submitted` and writes nothing. UNCHANGED:
  the Branch Manager price lock — a product Head Office has never priced (never costed into Central) still cannot be
  recorded by a manager ("has no Head Office (Central Stock) price yet"); default Branch Manager grants are
  `branches: view, create`. Tests: tests/branchManagerSubmitWithoutCentralStock.test.ts.
  **Follow-up (same day): a Branch Manager submits THEIR OWN draft without `branches:edit`.** Create / submit /
  approve are separate operations. `requireBranchDispatchSubmitter` (app/actions.ts): `branches:edit` holders behave
  exactly as before; otherwise a `branch_manager` who may record a dispatch (`branches:create` or
  `daily-reports:create`) may submit ONLY a draft they recorded (`createdById`), in a branch they are assigned to
  (`checkBranchAccess`). It does not grant edit, unapprove, reject, cancel, delete, approve or anyone else's draft.
  `submitBranchGoodsDispatch` now claims `draft → submitted` atomically (`updateMany where status "draft"`), so a repeated or
  concurrent submit is refused with one audit event and one version bump. The Branch Manager page marks their own drafts
  (`submittableByMe`) so the Submit button shows; the server is the rule. Never-priced products stay blocked from
  recording (price lock unchanged). Tests: tests/branchManagerSubmitOwnDispatch.test.ts.
- **2026-10-20 — Purchase-rate → Declarer Stock flow verified end to end; ONE OPEN OWNER DECISION.**
  Verified through the real actions (tests/purchaseRateToDeclarerStock.test.ts): the rate typed on a purchase
  (CDF per USD) is stored on that purchase and never rewritten by later purchases, company-rate changes or
  edits; CDF value → USD = CDF ÷ that purchase's rate, USD → CDF = USD × it; several purchases at different
  rates are valued line by line (not one blended rate); a blank rate stays null and is reported (`rateGap`).
  **Open decision — mixed-currency products:** `getDeclarerAverageLandedPurchaseCost` pools lines by
  currency and values the stock from the MAJORITY-currency lines only, so a product bought in BOTH CDF and
  USD leaves its minority-currency purchases out of the unit cost and of both valuations (e.g. 100 bags
  @1,000 CDF rate 2,800 + 50 bags @$0.50 rate 2,500: app 150,000 CDF / $53.57; per-line 162,500 CDF /
  $60.71). Fixing it changes the costing rule (it also feeds Declarer Dispatch cost snapshots), so it is NOT
  changed without an owner decision. Measure it on production with section 3b of
  scripts/diagnoseDeclarerStockReadonly.ts.
- **2026-10-20 — OWNER DECISION: Declarer Stock shows the same amount in both currencies.** Supersedes the
  "no company rate, ever" part of the 2026-10-19 purchase-rate rule, for the Inventory Declarer Stock card
  only. A product pool whose other-currency value has NO recorded rate (Opening Goods saved before the rate
  column; purchases/price records with a blank rate) is now expressed at the CURRENT COMPANY RATE instead of
  "—", marked "at company rate" (cell, View All row, totals "incl. X at company rate", tooltip with the
  cause). Recorded purchase/Opening/price rates ALWAYS win; with no company rate set the value stays "—";
  nothing is stored and no historical record is altered. `declarerValuationIn` adds `estimated`/
  `estimatedRows`; rows carry `valueAtCompanyRate`. Entering the real rate (Edit Declarer / Edit Purchase)
  replaces the estimate automatically. Tests: tests/declarerCompanyRateFallback.test.ts.
- **2026-10-20 — Production "No valuation in USD" explained; the app now names the cause.**
  Production diagnostic (Render Shell): all migrations applied, quantities reconcile, every purchase line
  and Set New Price record has a rate, but all 22 Opening Goods lines (JEDO, JEFF, Prince) have none (the
  column dates from 2026-10-19), so only dec t is valued in USD. Not a code defect and no rate is invented.
  Presentation only: pool lines carry `source` ("purchase" | "opening" | "priceChange");
  `landedCostInOtherCurrency` reports `missingSources`; rows carry `rateGap`; the CDF-pool USD cell tooltip
  and the View All row say which kind of record lacks the rate and the supported correction (Opening Goods →
  Edit Declarer; purchase → Edit Purchase; Set New Price → authorized correction). No figure, rate rule,
  row or quantity changed. Tests: tests/declarerRateGapCause.test.ts.
- **2026-10-20 — Real-data integrity audit (local `faraj_test` only; production not accessible).**
  No mock/demo/fake data and no error-swallowing fallbacks in runtime code; the seed script only
  upserts structural setup and is not run by Render's start command; no data cache layer
  (`unstable_cache`/`revalidate` absent, every DB page `force-dynamic`). Independent raw-SQL
  reconciliation matched the app exactly for Declarer Stock quantities, Central Stock quantities
  (16 products), supplier balances (incl. the dual-currency rule: each purchase converted at its OWN
  rate; transport recorded in its own currency), declarer valuations and all four branch balances
  (dispatch − payments + expense settlements − goods settlements ± opening, each at its own rate),
  and the Supplier/Branch Outstanding dashboard cards. Local DB holds 20 `[test]` declarers, 20
  customers, 2 branches, 1 user dated 2026-10-01 (historic leftovers; the current tests clean up).
  Kept as tests/dataReconciliationSql.test.ts (read-only quantity invariants).
- **2026-10-20 — Declarer Stock currency selector: "declarers disappear in USD" investigated.**
  Not reproducible: the loader (`getDeclarerStockByDeclarer`), table and View All dialog never filter
  by currency; the selector only picks `group.valueIn[currency]`. A five-declarer fixture (CDF-only,
  USD with rate, USD without rate, mixed, voided+dispatched) shows every declarer, with identical
  order/product counts/quantities in both views, in the real UI at desktop and phone width; values
  match hand calculations (a pool without a recorded rate shows "—" and the total says "N of M
  declarers valued", never hides the row). Code unchanged; tests/declarerStockBothCurrencies.test.ts
  pins this with independently calculated expectations. If it is seen on real data, capture that
  declarer's purchase/opening lines — the likely cause is a data shape not covered here.
- **2026-10-19 — Supplier Purchase deletion audit.** "Delete purchase" on a live purchase VOIDS it
  (row kept, marked Voided, audited) after the stock guards; on a voided purchase it hard-deletes.
  Added: stock refusals return a `hint` beside the pinned refusal text (approved Declarer Dispatches
  to unapprove first, or the Central Stock records to reverse); a voided purchase still referenced
  by Declarer Payments or Transport is not hard-deletable (SetNull would lose the link);
  `unapproveDeclarerDispatch` now runs the Central Stock protection under the stock locks; the
  Delete Purchase dialog states void vs permanent removal. Tests: tests/purchaseDeletion.test.ts.
- **2026-10-19 — Declarer deletion ("dec t") investigation.** The delete workflow is sound for an
  eligible declarer (no history): preview → password → hard delete → audit → row gone (browser-
  verified). A declarer with ANY history is by design never hard-deletable; the dialog offers
  Mark Inactive and the row stays listed as Inactive (history must stay reachable; it leaves the
  active pickers). Fixes: `getDeclarerDependents` now also counts `priceChanges` (Cascade — a
  hard delete would have silently destroyed Set-New-Price history) and `goodsReceipts` (SetNull —
  attribution loss; Supplier already counted its own); every dependency carries a `hint`
  (`EntityDeletionPreview.dependents[].hint`, optional, rendered by DeleteOrInactivateModal):
  transaction history → Mark Inactive; Opening Balance / Opening Goods → clear them in Edit
  Declarer, then permanent deletion becomes available. Clearing every opening-balance field in
  Edit Declarer used to be silently ignored — `updateDeclarer` now removes the row
  (`clearDeclarerOpeningBalance`, audited with the previous values); an edit that still carries
  the effective date (the form pre-fills it) never touches it. Guarded by
  tests/declarerDeletion.test.ts (real DB, all nine required scenarios).
- **2026-10-19 — Two UI text corrections (presentation only).** (1) Branches → Goods Dispatched
  form: the `Auto-filled from Central Stock price` cell note is gone; the auto-fill (authoritative
  Central Stock price, same currency, `autoFilled` flag cleared on manual edit) and the Branch
  Manager price-lock notes are unchanged. The supplier Goods Settlement form keeps its own note.
  (2) Dashboard dual-currency cards (`DualCurrencyStat`: Available Cash, Supplier/Branch
  Outstanding, Total Stock Value) no longer show the `Negative Balance` badge — the signed red
  amount already says it; the red class and negative flags are untouched. `NegativeBalanceBadge`
  stays on Finance (Available Cash) and Branches (outstanding panel/overview table). Guarded by
  tests/twoTextCorrections.test.ts.
- **2026-10-19 — System-wide UI text cleanup (presentation only).** Wording that restated a
  visible title, column or value was removed or shortened; no business logic, permission, API,
  model or validation/authorization message changed. Removed: the `incl. converted at purchase
  rates` / `at purchase rates` / `incl. converted` notes under Declarer Stock values (Inventory
  summary cells + total row, group modal rows + total) — the explanation survives only as the
  `title` tooltip; the unavailable-valuation indicators (`no valuation in <currency>`,
  `no purchase rate`, `N not valued in <currency>`, `k of n declarers valued`) are unchanged.
  Removed 18 page-header subtitles that restated the title (Customers ×3, Expenses, Expenses
  Report, Finance, Reports ×4, Inventory, Valuations, Adjustments, Products, Audit Log, Branch
  Accounts, My Branch, Report History) plus the hand-rolled Settings and report-workspace heads; Health Check and Monthly Branch Profit subtitles were
  shortened because they carry a rule. Card descriptions: Central Stock, Branch Stock, Reports
  (statements) removed; Opening Cash Balance, weekly chart, Branch-to-Branch, Currency Conversion
  History, Branch Expenses, Declarer Stock shortened (financial clarification kept). Empty states
  shortened (Products, Reorder levels, General/Settlement expenses, Branch-to-Branch) and the stale
  "Daily Report's Expenses step" wording on Branch Expenses replaced. Helper text shortened: My
  Account, Opening Goods notice (DeclarerForm), Delete Branch blocked paragraph. **Second pass
  (same day):** form-workspace subtitles that only restated the title removed (Add/Edit Branch,
  Inventory Valuation, Customer, Record Sale, Receive Customer Payment, Branch-to-Branch, Goods
  Dispatch, Receive Payment/Give Cash, Record Purchase, Declarer Dispatch); subtitles that state a
  rule kept (Branch Expense, Profit Adjustment, both Opening Balance forms, Branch Goods
  Settlement, New Expense). Notices that repeated the form subtitle shortened to the rule only
  (Opening Cash Balance, both branch opening balances, Declarer Dispatch destination, Stock
  Adjustment sign rule, Customer opening-balance sign rule, Profit Adjustment sign rule, New
  Expense section lines/notices). Hand-rolled page heads trimmed (Branch Payments, Settlement
  Report, branch Goods Settlement, Tasks, Business Goals, Task/Goal Detail, Trash, supplier Goods
  Settlement, Purchases, Transport); count subtitles (Suppliers, Branches, Users) keep only the count.
  Settings: duplicate "exchange rate is display-only" paragraph removed (the rate row says it),
  timezone/health-check/AI-analytics blurbs shortened. Captions: Drivers List, Transport
  Obligations, Branch Expense monthly summary, Driver Profile section captions, product/branch
  transaction-history labels, Branch Manager motivational line. Pins updated in
  tests/formWorkspace, transactionFormDesign (ordering now anchors on `ws-title`), transportTabs.
  Guarded by tests/uiTextCleanup.test.ts; tests/expensesReport + expensesPageSimplified pins
  updated to the new header shape.
- **2026-10-07 — Expenses Report is ONE unified transaction table (owner decision).** The
  Currency control no longer hides anything; it chooses how amounts are expressed. Columns are
  `Date | Description | Expense | Balance` (Expense = the transaction's amount, Balance = the
  running balance after it — never two currencies). **CDF** / **USD**: every approved expense is
  listed once with one running balance in that currency; an expense recorded in the other
  currency is expressed at **its own stored rate** (`CompanyExpense.exchangeRate`, snapshotted at
  entry) through `convertOneWay` — never today's rate, never the `ExchangeRate` timeline, never an
  invented one. An expense with no stored rate (a general expense may have none) and an opening
  balance in the other currency (openings store no rate) are **not converted**: the expense is
  still listed in its own currency ("40.00 USD — no rate") and leaves the balance untouched, and
  a note under the statement says what was left out. **CDF & USD**: still one table, each
  transaction once, with `Expense (CDF) | Expense (USD) | Balance (CDF) | Balance (USD)`; nothing
  is converted and the two balances are never added. All of it lives in `lib/expensesReport.ts`
  (`statementAmountIn`, `buildConvertedStatement`, `buildUnifiedStatement`) and the report view.
- **2026-10-07 — Expenses Report direction rule is REPORT-ONLY (owner correction): General Expense
  ADDS, Expense Settlement SUBTRACTS — in the Company Expenses Report statement and nowhere
  else.** `statementEffect` (`lib/expensesReport.ts`) is the one place: in the statement an
  Expense Settlement (`affectsBranchBalance`) always subtracts, whatever its stored
  `balanceEffect` (no row is rewritten); a General Expense adds unless it was recorded as
  Decrease. BBF = stored opening balances + `statementEffect` of every approved expense before
  the first day; Current bal = BBF + the lines shown. This is a presentation-level calculation
  **isolated to the report**: the canonical category fold `getExpenseCategoryBalances` /
  `expenseBalanceEffect` (`lib/expenses.ts`) is unchanged and still follows only the stored
  `balanceEffect`, so the Reports Center's category balances, Available Cash, the Cash Ledger,
  cash flow, branch / supplier / customer balances and stock are not affected — and the
  report's Current bal may therefore differ from the Reports Center's category balance wherever
  a settlement exists. Do not import `statementEffect` outside the report.
  **Row descriptions (final rule)** in the Expenses Report
  (`expenseStatementDescription`): a normal company expense shows the **exact name of its own
  expense category** (from the record's category relation — never the filter, never a generic
  "General Expense"); an Expense Settlement shows **"Settlement — <branch>"** — the
  type and the branch stored on that settlement ("Settlement — Luilu 1"); BBF is "BBF". The branch on a settlement row is descriptive only: the report has no branch control
  and is never filtered by branch. A general expense's typed description is not shown here (it
  remains on the Expenses list and the expense's own page).

- **2026-10-06 — Record Purchase and Declarer Dispatch: lined-table form design** (presentation
  only). Both workspace bodies carry `.txf` (`app/globals.css`, "Transaction form design"):
  titled section cards (`.txf-section`), rectangular 42px fields with a 6px radius, and a product
  grid (`table.txf-table`) whose inputs fill square, thin-lined cells — no input has a box of its
  own inside the grid; calculated cells are tinted read-only; the grid scrolls inside its frame on
  narrow screens. `TransactionProductLines` (used only by Record Purchase) and the dispatch
  table share the classes. No field, validation, calculation, action or date rule changed
  (`tests/transactionFormDesign.test.ts` pins the field inventory). Reuse `.txf` for any further
  transaction form rather than styling one separately.

- **2026-10-06 — Expenses Report: BBF is a true balance brought forward.** Supersedes the
  2026-10-05 note below that said BBF was the stored opening balance alone. Now, per currency:
  **BBF** = the category balance at the start of the statement's first day (opening + every
  approved expense dated earlier), **lines** = the approved expenses of the period, oldest first,
  each adding to the balance, **Current bal** = the category balance at the end of the last day.
  Both ends are the one canonical fold `getExpenseCategoryBalances` evaluated over
  `[start of records, from)` and `[start of records, to]` (`balanceAsOf`, `lib/expensesReport.ts`),
  so BBF + the lines always arrives at Current bal, wherever the statement starts. Consequence:
  Current bal equals the Reports Center's Ending Balance for the period *start of records → to*;
  for a period that starts later the Reports Center's "Opening Balance" column is still the stored
  opening and is therefore smaller than this BBF by the earlier expenses. The report also lists
  what it left out and why (not approved; approved in the other currency) under the statement, on
  screen only.
  **Direction (owner decision, same day):** each expense now carries its own —
  `CompanyExpense.balanceEffect`, `"increase"` (default; every pre-existing row) or `"decrease"`,
  chosen on the expense form ("Effect on category balance"). It is read in exactly one place,
  `expenseBalanceEffect` (`lib/expenses.ts`), which both the canonical fold
  (`getExpenseCategoryBalances` — so the Reports Center too) and the statement lines apply. The
  stored amount stays positive and the Expense column shows it as recorded; only the running
  balance moves down for a decrease. It is the **category-balance direction only**: a General
  Expense is still a cash outflow of its full amount and an Expense Settlement still raises the
  branch's balance, whatever the direction. Migration
  `20261006090000_company_expense_balance_effect` (additive column, default `increase` — no
  existing balance changes). Never derive a sign anywhere else.
  **No branch control (owner decision, same day):** the company Expenses Report is a category
  ledger — Expense Category → Date → Currency → View Report. The Branch dropdown, the `branchId`
  URL parameter and the Branch header row were removed; a branch-restricted user's statement is
  still bounded by their own branch access on the server. Branch expenses keep their own report.

- **2026-10-05 — Future transaction date policy.** Audit: no server action rejected a future date
  and only three forms capped the picker (client-side only); live balances counted future-dated
  rows while cash and reports did not. Now: 32 actual-transaction actions refuse a date after the
  current business date on the server (`lib/futureDatePolicy.ts`), 19 forms cap the picker;
  opening balances, due / arrival dates, tasks, goals and valuation periods are documented
  exceptions. No formula, schema or stored date changed. See §9 "FUTURE TRANSACTION DATE POLICY".

- **2026-10-05 — One canonical business date: remaining leaks closed and guarded.** The
  architecture (lib/businessDate.ts, lib/timezone.ts, `todayInZone`) was already in place and all
  create forms already used it; a system-wide audit found instants still being read as business
  dates in: the Audit Log From/To filter (UTC-midnight bounds on `createdAt`), stock adjustments
  (instant in `StockMovement.date`, read with UTC getters — adjustments page, Today summary),
  branch dispatch `receivedAt`, reminder dates / snooze label / monthly repeat (server-clock
  getters and `setMonth`), report document numbers, exchange-rate `effectiveAt` and profit-trash
  `deletedAt` displays, two browser-clock month/year defaults, and one unmounted form still
  carrying `fmtDateInput(new Date())`. All now go through the canonical helpers (new:
  `businessDateOfInstant`, `civilTimeInZone`, `storedDateToBusinessDate`, `addMonthsInZone`). No
  schema change and no stored date rewritten — existing rows read correctly through the new
  read path. Guard: six new patterns in `scripts/dateTimeAudit.ts` + `tests/businessDateCanonical.test.ts`.
  See §9 "FARAJ OS BUSINESS DATE RULE".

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
  figures. (BBF was at first the stored Opening Balance alone; since 2026-10-06 it is the balance
  brought forward — see the entry above.) CDF and USD are separate statements, never combined.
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

- **Dashboard reconciliation audit (2026-11-17).** Every Dashboard figure is a CURRENT-POSITION snapshot (`getDashboardOverview`, no date range): the Financial Position / Inventory Position panels and the Supplier / Branch Outstanding / Total Stock Value cards say so and show the business-timezone (Africa/Lubumbashi) time; only the Cash Collected / Available Cash / Total Expenses cards follow the date filter. Supplier / Branch / Customer / Declarer balances are dual-currency (each transaction with a saved rate is expressed in BOTH currencies); a Transport obligation is single-currency, so its native balances are two independent pools — the Dashboard's Transport "$" is therefore the USD VALUE of the whole balance (`getTransportOutstandingHistorical`: USD as is, each CDF obligation at the rate saved on its source, the active Finance rate only as a NAMED fallback, no rate → listed as unconverted FC, never 0) beside the native FC balance. Total Stock Value is the authoritative inventory valuation in each currency (Central saved-rate value + Declarer FIFO valuation + Branch value); Central products / declarers that cannot be valued are counted and named. Read-only reconciliation: `scripts/dashboardReconciliationDiagnostic.ts`. Known, intentional differences: the General Report's Transport row uses the owner's driver-sum rule (2026-11-05), the Dashboard / Transport report use all approved-source obligations + the company opening balance.

- **Single source of truth map (2026-11-17 system-wide reconciliation).** One authoritative function per metric; every screen, report and export reads it. Regression guard: `lib/systemReconciliation.ts` (matrix) + `tests/systemReconciliation.test.ts`; read-only audit for any database: `scripts/systemReconciliationAudit.ts`.
  | Metric | Authoritative function | Also shown in |
  |---|---|---|
  | Supplier / Branch / Customer / Declarer (financial) outstanding | `getSuppliersWithBalances` / `getBranchesWithGoodsBalances` / `getCustomersWithBalances` / `getDeclarersWithBalances` (canonical `foldOpeningBalance` & siblings) | Dashboard, General Report, balance reports, every statement closing balance |
  | Available Cash / cash position | `getAvailableCash` ← `getCashLedger` (canonical window) | Dashboard, Finance, Cash report, General Report (historical USD valuation) |
  | Total Expenses (approved, gross) | `getApprovedCompanyExpensesTotal` (period form: `getCompanyExpenseBreakdown`) | Dashboard card, Expenses page KPI, summary |
  | Transport Payable (owner decision 2026-11-17: = the General Report Transport = the sum of every driver's final balance) | `getTransportPayablePosition` (lib/drivers.ts, built on `getDriversOutstandingHistorical`) | Dashboard, Financial Position, Management summary, General Report. The Transport REPORT lists the wider basis (every approved-source obligation + company opening) — a different, labelled measure |
  | Central Stock value | `getWarehouseStockRowsForWarehouses` + `centralTotal` / `centralLandedValue` (lib/centralStockDisplay.ts) | Inventory, its downloads, Central Stock Report, General Report, Dashboard |
  | Declarer Stock value | `getDeclarerStockByDeclarer` → `valueIn[currency]` (complete declarers only) | Inventory, View All, downloads, Declarer Stock Report, General Report, Dashboard |
  | Branch Stock value | `getBranchStockRowsForBranches` (carrying cost; other currency at the current company rate — documented convention) | Inventory Branch Stock, Dashboard |
  | Stock quantities | `centralStockQuantity` / FIFO layers / `getBranchStockRowsForBranches` | Dashboard, Inventory, ledgers |
  Intentional, documented differences (not defects): the Expense Report's Ending Balance nets settlements/openings (gross approved expenses are a different measure); the General Report Transport row uses the driver-sum rule (2026-11-05); Branch Stock values use the existing current-rate display convention; saved (history) reports are snapshots of the day they were generated.


- **Exchange-rate standardization (owner decision 2026-11-17).** ONE rule wherever a rate is needed (service: `lib/rateResolution.ts`): (1) a valid SAVED historical rate always wins and is never overwritten; (2) otherwise the ACTIVE Finance → Exchange Rate (newest `ExchangeRate` row, `getActiveFinanceRate`) and the figure is flagged "Finance rate (fallback)"; (3) neither → the amount is shown unconverted and identified, never an invented rate or a silent 0. Applied to: Transport / Expenses / Cash (earlier), Central Stock valuation (`getCentralStockCostEvents` now values a purchase / settlement / dispatch with no saved rate at the Finance rate; `centralLandedValue` shows it, `centralFallback` flags it with "≈" on screens/downloads, `centralTotal` counts `fallback` and `unvalued`; unavailable only when no Finance rate exists), Declarer Stock valuation (`valueIn`, "estimated" basis) and the Declarer View All / detail / download unit prices (layers carry `fallbackRate`; cells flagged `*`). Tests: `tests/exchangeRateStandardization.test.ts`.
  **Deliberately NOT applied inside the account folds** (`foldOpeningBalance` / `foldBranchGoodsBalance` / `foldCustomerBalance` / `foldDeclarerBalance`, statements): a purchase / sale / dispatch with no saved rate carries no cross-currency leg, and a Finance rate there would create a USD leg that a CDF payment (direction "none") can never clear — a fully paid legacy invoice would show a phantom USD debt (verified by an experiment that was reverted). Those amounts stay in `unconvertedCdf/Usd` (shown, excluded from the converted total). Revisit only together with a decision on how single-currency payments clear the other leg.

- **Dashboard Financial Position is USD-only (owner decision 2026-11-17).** `lib/financialPosition.ts` (pure `partyUsd` / `buildFinancialPositionUsd`, built in `getDashboardOverview` as `financialPosition`) feeds `components/dashboard/FinancialPositionPanel.tsx`, titled "Financial Position (USD)" with Total Assets (the positive categories), Total Liabilities (the negative ones) and Net Position. Per category: cash = the General Report's historical cash valuation; Transport = `getTransportPayablePosition().usd` (identical to the General Report); parties = the account's saved-rate USD + its `unconvertedCdf` at the active Finance rate (marked ≈, accounts named), or — with no Finance rate — listed as NOT CONVERTED and excluded from the totals with a warning. Native CDF/USD stay in the modules, statements and reports. Intentional difference: the General Report's party rows stay on the saved-rate basis (each equals its detailed report's Total USD), so Financial Position = General Report row + the labelled Finance-rate fallback amount (the reconciliation matrix checks exactly that). Tests: `tests/financialPositionUsd.test.ts`, `tests/dashboardReconciliation.test.ts` (7, 8).

- **General Report management view + local fixture tools (2026-11-17, owner-approved).** Account balances and statements keep the saved-rate accounting behaviour (no Finance rate inside any fold; rate-less CDF stays CDF / `unconvertedCdf`). The General Report's party rows stay the Accounting USD Balance (= each detailed report's total). Beside them, `getGeneralReportUsd().management` (`partyManagement`, lib/financialPosition.ts) gives per party: Accounting USD Balance, Unconverted CDF (no saved rate), Estimated USD Equivalent ≈ (that CDF at the active Finance → Exchange Rate; `null` = no valid rate → NOT CONVERTED), Consolidated USD Management Value = accounting + estimate, plus the contributing accounts (`ManagementSummary.unconvertedAccounts`). Screen: the "Management USD Exposure" card under the sheet; exports: the same lines as `table.notes` (`managementExposureLines`), now rendered by CSV, Excel, PDF and Print. The Dashboard Financial Position party rows equal these consolidated values; Variance and the nine rows are unchanged. Reconciliation (`lib/systemReconciliation.ts`) keeps four separate measures per party (accounting, unconverted native, ≈ estimate, consolidated) — never forced equal.
  Local test-fixture tools (local test DB only, refuse any other URL): `scripts/listTestFixtures.ts` (read-only inventory + dependents) and `scripts/cleanupLocalTestFixtures.ts` (dry-run by default; `--apply` removes only "[test]" Products/Customers/Users with NO dependents and a test user's own notifications; keeps customers with sales, branches with daily reports, AuditLog, SavedStatement, GeneratedReport).

## Finance exchange-rate fallback policy (2026-11-19)

ONE typed reporting conversion — `convertForReporting` in `lib/reportingConversion.ts` (pure, client-safe; re-exported by `lib/rateResolution.ts`, which also reads the active Finance rate):
1. the amount's OWN saved historical rate (valid = finite, > 0) → `SAVED_RATE`, no marker;
2. otherwise the active Finance → Exchange Rate → `FINANCE_FALLBACK`, an estimate marked `≈` (tooltip `FALLBACK_NOTE`);
3. otherwise `UNAVAILABLE` → **NOT CONVERTED**: value `null` (never 0, never invented), excluded from converted totals (`sumConversions`) and warned.
Same currency → `SAME_CURRENCY`, returned exactly through no rate (nothing converts twice). Original amount/currency always accompany the result.

It is a REPORTING/VALUATION policy only. It is applied to: Dashboard / Financial Position / General Report management exposure (`lib/financialPosition.ts`, `lib/managementSummary.ts`), cash valuation (`valueCashLedger`), Transport Payable (`getTransportPayablePosition`), expense category display balances, Central Stock (`centralLandedValue`/`centralFallback`), Declarer Stock (layer `fallbackRate`, `inventoryExport.layerValueIn` → the helper), Branch Stock rows (`valueBasis`: the carrying snapshot has no rate of its own → other currency ≈ at the Finance rate, or NOT CONVERTED).
It is NEVER applied inside account folds (supplier / branch / customer / declarer / driver balances, statements, payment allocation, settlement math), FIFO layers, purchase / landed costs or dispatch snapshots — a fallback there creates phantom USD debts. Saving a new Finance rate only appends an `ExchangeRate` row.

## Authoritative Net Driver Outstanding (2026-11-19, owner decision)

ONE signed figure in four places — Suppliers → Transport → Generate Report (whole-company, default window: its **Total row**), Transport → Drivers List (a net bar above the table), Dashboard → Transport, Faraj General Report → Transport.
Per driver and currency (existing pipeline, unchanged): `opening + approved obligations − approved Transport payments − ALL approved Other payments`; positive = Faraj owes the driver, zero = settled, NEGATIVE = overpaid (a credit for Faraj) — never clamped, never absolute-valued; pending payments never reduce it.
`lib/driverOutstanding.ts` (`aggregateDriverOutstanding`) SUMS those signed balances and keeps gross obligations / gross payments / Other payments / owed / credit apart from the net; `getDriversOutstandingHistorical` → `getTransportPayablePosition` (Dashboard, Financial Position, General Report) and the report's Total row all read it. `lib/transportReconciliation.ts` + `scripts/transportFourWay.ts` compare the four paths.
Unchanged by design: obligations with NO driver and the company-wide Transport Opening Balance are NOT in this total (listed in the report and named in its note); the USD value uses saved source rate → Finance fallback (≈) → unconverted. A filtered / scoped / date-bounded Transport Report keeps slice totals (labelled "Total (listed obligations)") and names the all-time net in its note.

## General Report: Management USD Exposure REMOVED (2026-11-19, owner decision)

The General Report's "Management USD Exposure — Suppliers, Branches, Customers, Declarers" section (Accounting USD Balance / Unconverted CDF / ≈ Estimated USD / Consolidated USD columns, its notes, `managementExposureLines`, `partyManagement`, `MGMT_LABELS`, the `management` field of `GeneralReportUsd`) is gone — supersedes the 2026-11-17 "General Report management view" entry above. The General Report is the nine rows + Variance, each row read from its own feature (no second formula); the Variance is the plain sum of the displayed rows.
The conversion information now lives in each feature's OWN report: the four party reports (Suppliers / Branches / Customers / Declarers) name their unconverted CDF per account and show its ≈ estimate at the active Finance rate — or NOT CONVERTED when none exists (`unconvertedCdfNote`); the Expenses and Cash reports carry their own fallback notes; Transport is the authoritative Net Driver Outstanding. The Dashboard's Financial Position (partyUsd) is a separate Dashboard feature and is unchanged.
A selected General Report period travels with the View links of the period-aware rows (the four party balances → "Closing balance for the period", the balance AS OF the period end; Expenses); Central Stock, Declarer Stock, Cash and Transport are always live and carry no period. `scripts/generalReportAudit.ts` is the read-only trace of every row.

## General Report — period basis and live rows (2026-11-19)
- With a selected period, Suppliers, Branches, Customers, Declarers are closing balances as at the period end, and Expenses is the cumulative ending balance as at the period end. Central Stock, Declarer Stock, Cash and Transport are the CURRENT (live) figures: no as-of reader exists for them. Screen rows carry a LIVE tag, a basis note sits under the table, and exports carry the same note (`generalReportBasisNote`, `LIVE_ROW_KEYS` in lib/generalReportPeriod.ts). Historical balances are never fabricated.
- As-of feasibility: Cash could be rebuilt from the ledger but that changes the owner's live-cash rule and includes retroactive approvals — a business decision, not implemented. Central Stock, Declarer Stock and Transport would need new valuation/fold paths — not supported.
- Every diagnostic script (transportPayableReconciliation, transportInvestigation, transportFindings, generalReportAudit) installs the shared guard in lib/readOnlyPrisma.ts before any app module, must see all nine start-up write probes refused (else exit 2 before any data query), prints the database name only, and is covered by tests/diagnosticsSafety.test.ts.

## Targeted fixes batch (2026-11-28, owner decisions) — these supersede older text above where they differ
- **Declarer balance = charge on dispatch**, all screens, all history. Purchases only record goods held; the owed amount is Σ (quantity × declaration value of the FIFO purchase layers consumed by APPROVED dispatches) via `getDeclarerCharges` / `relevantCharges` (lib/declarers.ts), folded by the unchanged `foldDeclarerBalance`. Opening goods, adjustment units and purchases dated before the declarer's opening balance never charge. Statement column: "Declaration Value".
- **Branch-paid payments (corrected 2026-11-29):** a Supplier / Declarer payment with a branch is paid with THAT BRANCH'S money: approved, it reduces the supplier/declarer balance and the branch's outstanding (`branchAttributedRows`) and moves **no company cash** (`COMPANY_CASH_PAYMENT_WHERE` in getCashLedger), so no Cash Flow row. No branch = company cash as before. Rows approved before migration `20261128090000_payment_branch_attribution` stay false (company cash). Receive Cash and Customer Payments are never attributed. Payment charges remain a company-cash expense. Assumption: the branch's money used was not already recorded as company cash (e.g. in a Daily Report).
- **Cash at Hand USD** (General Report, Dashboard Financial Position, Cash Report note): native USD + CDF balance ÷ ACTIVE Finance rate (`lib/cashAtHand.ts`). No rate → NOT CONVERTED. The Faraj General Report shows only the CASH row — no separate breakdown on screen or in its exports (owner decision 2026-11-30); the Cash Report keeps its note.
- **Positive stock adjustments** are costed at the last purchase on or before their date (`lib/lastPurchasePrice.ts`); derived, nothing stored.
- **Transport driver** can be changed only for dispatch-linked transport (changes the dispatch's driver; inventory:edit, plus inventory:approve when approved).
  A reassignment moves ALL of that dispatch's transport obligations with their payments; amounts, charges, dates, references, driver openings and "Other" driver payments are not changed. The dispatch audit entry names every transport (and its reference) with the old and new driver; payment audit entries name the current driver. Transport reconciliation counts approved payments only.
- **Deploying migration `20261128090000_payment_branch_attribution`:** it must be applied BEFORE the new code serves requests (otherwise P2022 on Available Cash and branch balances). It adds `affectsBranchBalance` to SupplierPayment and DeclarerPayment and sets it TRUE on every not-yet-approved payment that has a branch — count those on the target database first. Confirm the host's actual start command runs `prisma migrate deploy`. Pause payment entry/approval during the change-over: old code treats a flagged payment as company cash.
- UI term "Branch Payment" is shown as **"Cash Collection"** (stored kind values and models unchanged).

## Historical accounting integrity (2026-11-30) — supersedes the declarer and payment-edit text above where they differ
- **Declaration charges are established at approval** and stored on the dispatch (`DeclarerDispatch.declarationAllocation`, lib/declarerCharges.ts). Unapprove clears it; approve establishes it again. Dispatches approved before the column exist without one and are derived from only what was recorded by their approval time. No backfill.
- **Editing an APPROVED dispatch** amends its stored charge (`amendAllocation`): goods it still carries keep their established values, a smaller quantity releases the newest units, only added units are allocated from what is available now; a date change moves the owed date. Refused if it would move another dispatch's charge; the audit entry shows the charge before → after.
- **Stock adjustments never create or remove a charge**: a decrease uses up Opening Goods only; added units are not chargeable. Stock quantities and valuation still include them.
- **Later changes cannot rewrite a charge**: a purchase entered afterwards (however backdated) never reaches it; editing/voiding/deleting a purchase, editing Opening Goods or unapproving an earlier dispatch is refused when it would change a derived charge or remove charged units (`guardEstablishedCharges`) — unapprove the named dispatches first. Correcting a purchase's declaration value does not move a stored charge until that dispatch is unapproved and approved again.
- Declarer Stock VALUATION is still the date-ordered FIFO (lib/declarerFifo.ts), independent of the charge allocation.
- **Payment edits keep the stored treatment** (settlement and flow direction, branch-paid flag). For Supplier/Declarer payments only a changed branch selection changes it (lib/paymentTreatment.ts). Every payment edit audits old and new values.
- **Deploying `20261130090000_declarer_dispatch_charge_snapshot`:** additive nullable column; apply before the new code (otherwise dispatch queries fail with P2022). Rolling back code leaves stored allocations unused.


## Branch-paid Transport / Driver payments and General Expenses, Declarer Statement accuracy, Declarer Set New Price (2026-12-03, owner decisions) — supersedes the older text above where it differs
- **Branch-paid rule extended.** A Transport Payment, an "Other" driver payment (`TransportPayment` / `DriverPayment` `branchId` + `affectsBranchBalance`) and a General Expense (`CompanyExpense.paidByBranchId`) can be paid with a branch's own money, exactly like a Supplier / Declarer payment (lib/metrics.ts: `COMPANY_CASH_PAYMENT_WHERE`, new `COMPANY_CASH_EXPENSE_WHERE`, `branchPaidRows`, `loadBranchAttributedPayments`). Approved, it reduces the payee (transport / driver balance, or the expense category figures — unchanged by who paid) AND the branch's outstanding, and moves **no company cash** (left out of `getCashLedger` and `getTransportPaymentsTotal`). No branch = company cash as always. Rows saved before migration `20261203090000_branch_paid_transport_expense_reprice` stay company cash (no backfill). Charges stay a company-cash expense.
- **Transport / driver payments** carry one amount + currency and no stored rate, so a branch-paid one reduces only that currency of the branch's outstanding. **A General Expense paid by a branch** reduces both currencies at the expense's own stored rate (a rate is required, as for an Expense Settlement). A General Expense keeps `branchId` null; the payer is `paidByBranchId` (so the Expense Settlement fold and every `branchId` reader are untouched). Editing keeps the stored payer unless the form sends another (`editedBranchTreatment`); every edit/approve/unapprove/delete audits where the money came from and, for expenses, the branch outstanding before → after.
- **Declarer Statement.** Goods Received rows stay as information rows labelled "not charged until dispatched" (no debit, credit or balance effect). A transaction's Summary quantity counts only its CHARGED units — a dispatched quantity with no declaration value is its own labelled row (`Entry.unchargedGoods`) and is never added into it. Charges still come only from the stored allocation (`getDeclarerCharges`), never from a current price.
- **Declarer Set New Price now reprices the stock on hand** (valuation only): `StockPriceChange.appliesToStock` (true for declarer prices saved from 2026-12-03) is replayed in `replayFifo` (`FifoReprice`) in date order, after same-date inflows and with the outflows by creation time. Units on hand at that moment are valued at the new landed price; a dispatch dated/created before it keeps the cost it consumed, one after it records the new cost for Central Stock (`recostApprovedDispatchFromFifo`). A layer in the other currency converts at the price's own saved rate, or is left untouched when there is none. It never changes a declaration charge, an approved dispatch line, a balance, a payment or a statement; prices saved before the rule (`appliesToStock` false) stay the reference-only figure they were.
- **Deploying `20261203090000_branch_paid_transport_expense_reprice`:** additive nullable / defaulted columns; apply before the new code (otherwise payment, expense and price queries fail with P2022).

## Goods Received display and the Declarer account ledger (2026-12-03) — the declaration charge stays ON DISPATCH
- A short-lived "charge at purchase" variant was built and REMOVED the same day (owner clarification): Goods Received never create a debit, credit or balance effect; the charge is the saved allocation of an APPROVED dispatch (negative balance = the declarer owes Faraj; the charge deepens it), approved payments bring it toward zero, pending payments move nothing, unapprove / edit / delete reverse once.
- A Goods Received row reads exactly `Goods Received — <product>`. Its **Declaration Value** is the purchase line's saved **Declarer Total** (quantity × declaration value, in the purchase's currency) — never re-priced, never the supplier total, never multiplied again. It is information only.
- **Both currencies:** in the purchase's own currency statement the total is the main figure; in the other currency's statement it is the MAIN Declaration Value too, converted at the purchase's own saved rate (e.g. 10,000 FC at 2,350 = $4.26), the original total in the Equivalent column; no saved rate = a dash. The Summary row shows the purchase's whole Declarer Total. Actual dispatch rows are unchanged (per-unit declaration value, debit, equivalent).
- Header: "Declaration Value" (screen and exports).

## Definitive Declarer workflow (2026-12-03) — PURCHASE = declaration charge; DISPATCH = inventory only

This **supersedes** "the declaration charge stays ON DISPATCH" above (and the 2026-11-28 charge-on-dispatch decision) for every purchase recorded from now on.

- **Purchase creates the charge.** `SupplierPurchase.declarationOnPurchase` (migration `20261203150000_declarer_charge_on_purchase`, default `false`) is set `true` when a purchase is saved with a Declarer (or an edit first routes an un-declared purchase through one). `lib/declarers.ts loadChargeFacts` derives one `DeclarerCharge` per product line (`purchaseId`, `dispatchId: ""`): quantity × declaration value, in the purchase's currency at its own saved rate, dated the purchase date; voided purchases are excluded. Derived, never stored, so edit / void / delete reconcile by themselves and a charge can never be duplicated or orphaned. The supplier total / purchase price is never used.
- **Dispatch never charges.** `approveDeclarerDispatch` stores an explicit empty `declarationAllocation` (`[]`); `amendAllocation` never adds a charge for added units; dispatch unapprove / edit / delete / reapproval move no Declarer figure. Purchases flagged `true` are not dispatch layers, so a dispatch can never reach them.
- **History is kept.** Purchases recorded before the rule (`declarationOnPurchase = false`) keep whatever approved dispatches already established (stored snapshot, or derived for pre-snapshot dispatches). Those historical charges still appear as dispatch rows (they are the only way the existing running balance can be explained); a dispatch that established no charge has **no** statement row. Un-approving a pre-rule dispatch removes its historical charge and re-approval does not re-create it. Undispatched units of pre-rule purchases are not charged by anything until a reviewed backfill — `scripts/declarerChargeReconciliationPlan.ts` (read-only) reports the per-declarer amounts; nothing is backfilled automatically.
- **Statement.** A purchase-charge row is "Purchase — <product>" with Declaration Value = the saved Declarer Total, Debit = the same amount, and the other currency's view at the purchase's own saved rate (`shownGoods.total`, `purchaseCharge`). No separate "Goods Received" row exists for such a purchase (pre-rule purchases keep their informational Goods Received row). Payments unchanged: approved only, move the balance toward zero.
- Tests: `tests/declarerPurchaseCharge.test.ts` (Prince −9,600 → −19,600 → dispatches 40/60 unchanged → −14,600 → −10,600; multi-line / multi-declarer / USD; edit, void; legacy history). Tests protecting historical charges build pre-rule fixtures (purchase flagged `false` + `declarationAllocationFor` snapshot).

### Reconciling a pre-rule record (2026-12-03, Prince screenshot) — SUPERSEDED 2026-12-04: the tool and its scripts were removed; see "Declarer ledger = purchases + payments, computed live" below
A pre-rule purchase (`declarationOnPurchase = false`) shows only an informational "Goods Received" row, and a dispatch approved before the rule still carries its established charge — e.g. −9,600 − 100,000 + 50,000 = −59,600 while the 10,000 purchase debit is missing. `lib/declarerChargeReconcile.ts` / `scripts/reconcileDeclarerCharges.ts` (dry-run by default, local test databases only) move named records onto the definitive workflow: it sets the named dispatch's snapshot to an explicit empty one (`[]`, inventory untouched) and flags the named purchase `declarationOnPurchase = true`. It refuses a purchase that a still-charging dispatch also draws on (double charge), prints the exact rollback, and changes no amount, date, rate, payment, opening balance or audit row. Result: −9,600 − 10,000 + 50,000 = 30,400.

### Transport / Driver payment charges follow the payment's funding source (2026-12-03)
The optional Charges on a Transport Payment or an "Other" Driver Payment are part of the same transaction, so they are funded by the same source as the principal. `lib/paymentCharges.ts` `syncPaymentChargeExpense` now takes `paidByBranchId`; `approveTransportPayment` / `approveDriverPayment` pass the payment's `branchId` when `affectsBranchBalance` is true (else null). The linked charge expense then carries `CompanyExpense.paidByBranchId`: it is left out of company cash (`COMPANY_CASH_EXPENSE_WHERE`) and counted in that branch's outstanding (`BRANCH_PAID_EXPENSE_WHERE`, own currency) — total deduction = payment + charges from the branch, 0 from Available Cash. No branch = unchanged (cash pays both). Unapprove cancels the charge row (history kept) and reverses both from the original source; edit → re-approve rewrites the same (unique) row with the new payer/amount. A payment saved with a branch BEFORE the branch-paid rule (`affectsBranchBalance = false`) keeps its charge in company cash. (Supplier / Declarer charges follow the same rule since 2026-12-07 — below.)

### Declarer ledger = purchases + payments, computed live (2026-12-04, owner decision "everywhere, computed live")
**This section SUPERSEDES every earlier Declarer statement it contradicts**: "Declarer balance = charge on dispatch", "Goods Received rows stay as information rows", "pre-rule purchases keep their informational Goods Received row" and the per-record reconcile tool. Where those older paragraphs still read that way, this one is the rule. `scripts/verifyDeclarerLedger.ts` is the read-only audit (independent recompute vs every reader, both currencies, no dispatch rows).
The Declarer Statement and every Declarer balance (list, detail, as-of, dashboard, reports, exports) now come from ONE rule: every non-voided purchase line charges `quantity × declarationFee` once, in the purchase's currency at its own saved rate, dated the purchase date (opening-balance eligibility via `relevantCharges` unchanged), and approved payments reduce it. `lib/declarers.ts getDeclarerCharges` no longer reads dispatch charges or the `declarationOnPurchase` flag (the flag is kept in the schema and still set on new purchases, but it no longer changes any figure). A dispatch — pending, approved, with or without a stored `declarationAllocation` snapshot — has no row, no charge and no effect; `buildDeclarerStatement` has no Goods Received or dispatch loop. Nothing is rewritten in the database, so it works on every existing record (no backfill, no reconciliation run). Consequence the owner accepted: pre-rule purchases that dispatch charges used to cover only partly are now charged in full, so balances move on deploy (local example: prince −59,600 FC → −982,000 FC). The one-off reconciliation tools (`declarerGlobalReconcile`, `declarerChargeReconcile`, their scripts and tests) were removed as obsolete. Declaration Value on a legacy-looking cross-currency row is always converted to the statement's currency at the row's saved rate (`unitInLedger`), a dash when no rate was saved.

## Payment charge allocation on every payment form, and Declarer Stock price display (2026-12-07) — supersedes the older text above where it differs
- **Charges follow the payment's money.** `lib/paymentCharges.ts` `chargeFunding(payment)` is the one rule: branch-paid → the charge expense carries `paidByBranchId` (no settlement `branchId`) and the payment's `exchangeRate`, so the branch's outstanding falls by payment + charge and company cash does not move; otherwise company cash. `PaymentChargeSource.paidByBranchId` is required, so a new caller must decide. Transport / driver rows store no rate, so a branch-paid one reduces only its own currency view.
- **Branch account forms:** Cash Collection and Branch-to-Branch charges are paid by the SENDING branch. Give Cash charges stay on company cash (the company sends; the branch receives).
- **FINAL funding rules (owner-confirmed 2026-12-07; do not reinterpret).** Supplier, Declarer, Transport, Driver: selected branch pays amount and charge, else company cash. General Expense: selected branch, else company cash. Cash Collection: company receives; the sending branch pays the charge. Give Cash: company pays amount and charge. Branch to Branch: sending branch pays amount and charge; no company cash. Receive Cash / customer payments stay incoming. The one code for "who pays the charge" is `chargeFundingFor`; never decide it in a handler.
- **Every route** that approves a payment books its charge, including Daily Report approval (`syncApprovalToLinkedPayments`). Approve, unapprove and delete check branch access (a record with no branch needs all-branch access). Declarer Dispatch deletion and the supplier-payment reset remove the linked charge rows. A branch with any payment record cannot be hard-deleted.
 the source list of `getCashLedger` (lib/metrics.ts). A new payment type must be added there and to `tests/paymentFormMatrix.test.ts`, which drives every cash form's server actions with/without a branch and checks cash and branch balances through approve, unapprove, edit and delete.
- **Deleting an unapproved payment** removes its cancelled charge row on all seven delete paths (`removeCancelledChargeExpense`).
- **Payment edit forms reload the saved record on every open.** They stay mounted in their table row, so a branch or amount abandoned with Cancel could otherwise be saved later. **Edit Conversion** now recalculates the converted amount when direction, amount or rate change (unless typed by hand), as Add does; before, the old figure could be saved within the 10% tolerance.
- **Rows approved before this** keep their charge on company cash. Nothing is rewritten; `npx tsx scripts/auditBranchPaidChargesReadonly.ts` lists them (read-only), including Cash Collections and Branch-to-Branch transfers. Correction, per owner decision: unapprove and re-approve the payment.
- **Edit Product** re-reads the current record on every open and sends a price only if the user changed the one shown. Before, state created at mount survived `router.refresh()`, so saving any field could write an old price back (a real `StockPriceChange` row: "old → older" in the price-change records is its trace).
- **A set price converts at its own saved rate** (`FifoLayer.landedRate`), for landed cost and value only; purchase price / fee / transport still convert at the purchase's rate. A two-currency product now reads the price that was entered.
- **Reference-only prices (saved before 2026-12-03, `priceSet.applied = false`)** are marked "not applied" in the Declarer Stock list; saving the same figure again applies it. Never applied automatically.
- **Duplicate guard** refuses only a re-send of the latest change, so returning to an earlier price is allowed.
- **OWNER RULE (final): a price change covers only stock already RECORDED when it was made** — by recording time, never approval time, whatever business date the stock carries. Back-dated and same-day stock recorded later keeps its own cost; stock recorded earlier but approved later is covered. Declarer: `replayFifo`'s reprice step skips later-recorded layers (verbatim copy in `scripts/declarerFifoReconcile.ts`). Central: `StockCostEvent.recorded`; `walkMovingAverage` leaves that share of the pool at its own cost (outflows leave every share in proportion). A goods receipt's recording time is the earlier of the receipt and its linked purchase. Branch Goods Dispatch snapshots exclude price changes made after the dispatch was recorded, or dated after the dispatch's own date — so a back-dated dispatch takes the price of its date (`getCentralCarryingUnitCosts(ids, { date, recordedAt })`).
- **Reference-only prices are never applied automatically**; an authorized user re-saves them with Set New Price. Purchase lines are never rewritten.
- **Known limits:** editing a record keeps its original recording time, including lines added by the edit; the Branch Dispatch rule only removes price changes that do not apply (other receipts still move the average until approval, as before).
- **Edit Product** labels a declarer price in that stock's own currency. Only the price is stale-checked; other product fields are last-save-wins.
- **Read-only reports:** `scripts/auditDeclaredStockPricesReadonly.ts`, `scripts/auditBranchPaidChargesReadonly.ts`, `scripts/reconcileFinancialReportsReadonly.ts`.
- `scripts/declarerFifoReconcile.ts` keeps its verbatim copy of the engine.
- Tests: `tests/branchPaidPaymentCharges.test.ts`, `tests/declarerStockPriceDisplay.test.ts`, `tests/paymentFormMatrix.test.ts`.

## Transport and driver payment exchange rate (2026-12-08) — supersedes the 2026-12-03 "no stored rate" text above

- **Saved on the payment.** `TransportPayment.exchangeRate` and `DriverPayment.exchangeRate` (CDF per 1 USD, nullable; migration `20261208090000_transport_payment_exchange_rate`). Nothing is back-filled.
- **Source.** The active Finance → Exchange Rate (`getActiveFinanceRate`). Forms prefill it (`components/suppliers/TransportRateField.tsx`) and, like the other payment forms, allow it to be typed over by whoever may record the payment; the audit line names a differing rate. A new payment with no rate available is refused. An edit that sends no rate keeps the saved one (or none). Approval never sets or changes it.
- **Branch-paid.** With a saved rate the payment and its charge reduce BOTH currency views of the branch (the Supplier / Declarer / General Expense rule). Without one, only the recorded currency, as before. Company cash always moves only the recorded currency.
- **Valuation.** Approved CDF "Other" driver payments are valued at their own rate (`valueOtherPayments`, lib/transport.ts). An obligation's outstanding is still valued at its SOURCE rate; payment rates do not revalue it.
- **Display.** `lib/transportRate.ts` is the one formatter: "Not recorded" / "Not available" for a payment without a rate. The Transport Report stays obligations-only.
- **Old rows.** `scripts/auditTransportPaymentRatesReadonly.ts` lists them (read only). A back-fill needs separate owner approval.
