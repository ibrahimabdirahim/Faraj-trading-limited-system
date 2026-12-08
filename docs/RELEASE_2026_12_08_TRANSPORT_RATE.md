# Release: transport and driver payment exchange rate (2026-12-08)

Status: prepared. **Not merged, not deployed.** Each merge into `main` deploys to production and needs the owner's approval.

## What changes
- Transport and driver payments save their own exchange rate (FC per $1). The field is prefilled with the current Finance rate, including for back-dated payments, and can be changed by anyone who may record the payment.
- A new payment is refused when no rate exists in Finance and none is typed.
- The audit log notes a rate that differs from Finance; an edit records the old and new values.
- A branch-paid payment and its charge reduce **both** the CDF and USD branch balances at the saved rate. Company-paid payments move company cash in the currency paid only.
- Payment history, driver profile, detail screens, statements, daily branch report and exports show the saved rate. Old payments show "Not recorded" / "Not available".
- No historical back-fill. No payment amount, date or branch allocation is changed.

## Order of release
1. `fix/ci-verify` into `main` (CI test database and test fixes; no migration).
2. `feature/transport-payment-rate` into `main` (this change; one migration).

Use **merge commits**, not squash: the second branch is built on the first.

## Migration `20261208090000_transport_payment_exchange_rate`
Adds a nullable `exchangeRate` column to `TransportPayment` and `DriverPayment`. No rows are updated.

Risks:
- **Migration skipped.** The app starts and `/api/health` still reports ok (it only runs `SELECT 1`), but cash, branch balances, the dashboard summary, the cash ledger and transport payables fail with Prisma error P2022.
- **Short table lock.** Adding a column locks each table briefly and waits for transactions already using it. Deploy at a quiet time.
- **Rollback.** See below.

## Before merging step 2
Check in the Render dashboard itself; a value set there overrides `render.yaml`.

- [ ] Correct web service, and its deploy branch is `main`
- [ ] Start command: `npx prisma migrate deploy --schema=database/prisma/schema.prisma && npm run start`
- [ ] Pre-deploy command: `npx prisma migrate deploy --schema=database/prisma/schema.prisma`
- [ ] A fresh database backup exists and has been downloaded
- [ ] Environment variables left as they are (this release needs no new or changed variable)
- [ ] UTC and America/New_York checks green on the pull request
- [ ] A Finance exchange rate is set and current
- [ ] Noted down: available cash, branch balances, General Report variance, transport payable

## After deploying
1. The deploy log shows the migration applied.
2. In the Render Shell, expect "Database schema is up to date":
   `npx prisma migrate status --schema=database/prisma/schema.prisma`
3. Open the dashboard, branch accounts, General Report and transport screens. Do not rely on the health check.
4. Compare the noted figures. With no new activity they should be identical.
5. Run the read-only historical audit and keep its output (it writes nothing):
   `npx tsx scripts/auditTransportPaymentRatesReadonly.ts`
6. Check the rate and USD value on the first real payment. Do not create test payments in production.

## Rollback
Redeploy the previous version in Render. **Leave the two columns in place**; dropping them loses saved rates.

Rehearsed on a copy of test data: the old code starts and reads the upgraded database, and CDF balances and company cash are unchanged. Branch-paid payments saved with a rate stop reducing the **USD** branch balance until the new code is back. Payments recorded while rolled back are saved without a rate.

## Behaviour worth knowing
- The daily branch report's cash summary moves only the currency actually paid; the USD equivalent is shown in the line text. The branch account moves in both currencies.
- The daily report CSV is the all-branch summary table and does not list individual payments.

## Historical back-fill
Not part of this release. The audit script only classifies old payments. Any back-fill must be documented, reversible and approved separately.

The live declarer balance reconciliation is separate and still open: [OUTSTANDING_DECLARER_RECONCILIATION.md](OUTSTANDING_DECLARER_RECONCILIATION.md).
