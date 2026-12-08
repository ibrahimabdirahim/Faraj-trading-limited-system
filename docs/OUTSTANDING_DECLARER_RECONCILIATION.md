# Outstanding: live production declarer balance reconciliation

Status as of 2026-12-08: **not done.** No production data has been read for it, because no production database access was available. It is independent of any release.

## Rules
Read-only. No inserts, updates, deletes, migrations, adjustment entries or apply scripts. Nothing is corrected automatically. A local test database is not a source of truth for production.

## What is needed
Either the output of the commands below, run in the Render Shell, or a database login that has `SELECT` rights only.

1. Every declarer, recomputing Closing = Opening + Purchases − Payments and comparing it with the list, as-of balance, detail view and statement, in CDF and USD:

   ```
   ALLOW_NON_LOCAL=1 npx tsx scripts/verifyDeclarerLedger.ts
   ```

2. The two suspect records. `PR-569TQT7M` and `PR-FZ25653B` were seen as local reference names (`PR-` plus the end of a record id), so they may not match production:

   ```
   ALLOW_NON_LOCAL=1 npx tsx -e "import('./lib/db').then(async ({prisma})=>{const r=await prisma.supplierPurchase.findMany({where:{OR:[{invoiceNumber:'PR-569TQT7M'},{invoiceNumber:'PR-FZ25653B'},{id:{endsWith:'569tqt7m'}},{id:{endsWith:'fz25653b'}}]},select:{id:true,invoiceNumber:true,date:true,currency:true,exchangeRate:true,voidedAt:true,declarer:{select:{name:true}},lines:{select:{productName:true,quantity:true,unitCost:true,declarationFee:true}}}});console.log(JSON.stringify(r,null,2));await prisma.\$disconnect()})"
   ```

## Then
A reconciliation table (declarer, currency, live balance, expected balance, difference, status) and, for each suspect record, a proposed correction with current value, proposed value, reason and expected balance. Applying any correction needs separate approval.
