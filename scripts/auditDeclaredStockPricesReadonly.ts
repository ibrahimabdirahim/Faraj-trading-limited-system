// READ ONLY. Set New Price history: which saved prices are applied, which are reference only, which products may be showing something other than the last price entered, and which records the
// recording-time rules (2026-12-07) value differently. The whole connection is opened with default_transaction_read_only, so Postgres itself refuses any write.
// Run:  npx tsx scripts/auditDeclaredStockPricesReadonly.ts
//
// It corrects nothing. To apply a listed price the owner opens Set New Price on that stock row and saves the price they want — a new, dated record through the application (never SQL).
import "@prisma/client"; // loads .env

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  process.env.DATABASE_URL = `${url}${url.includes("?") ? "&" : "?"}options=-c%20default_transaction_read_only%3Don`;
  const { prisma } = await import("../lib/db");
  const { getDeclarerStockRows, getDeclarerFifoResult } = await import("../lib/declarers");
  const { getCentralBranch, getWarehouseStockRowsForWarehouses } = await import("../lib/distribution");
  const { fmtDateInput } = await import("../lib/format");
  try {
    const ro = await prisma.$queryRaw<{ ro: string }[]>`SELECT current_setting('transaction_read_only') AS ro`;
    if (ro[0]?.ro !== "on") throw new Error("The connection is not read-only — stopping.");

    const changes = await prisma.stockPriceChange.findMany({ orderBy: [{ date: "asc" }, { createdAt: "asc" }], include: { product: { select: { name: true } }, declarer: { select: { name: true } } } });
    const pools = new Map<string, typeof changes>();
    for (const c of changes) { const k = `${c.declarerId ?? ""}|${c.productId}`; pools.set(k, [...(pools.get(k) ?? []), c]); }
    const central = await getCentralBranch();
    const centralRows = central ? ((await getWarehouseStockRowsForWarehouses([central.id])).get(central.id) ?? []) : [];
    const declarerRows = new Map<string, Awaited<ReturnType<typeof getDeclarerStockRows>>>();

    const current: object[] = [], reverted: object[] = [], recordedLater: object[] = [], lateApproved: object[] = [];
    for (const list of pools.values()) {
      const last = list[list.length - 1];
      const { productId, declarerId } = last;
      const stock = declarerId ? `Declarer — ${last.declarer?.name}` : "Central Stock";
      let onHand = 0, shown = 0, status: string;
      if (declarerId) {
        if (!declarerRows.has(declarerId)) declarerRows.set(declarerId, await getDeclarerStockRows(declarerId));
        const row = declarerRows.get(declarerId)!.find((r) => r.productId === productId);
        onHand = row?.quantity ?? 0; shown = row?.unitCost ?? 0;
        status = onHand <= 0 ? "no stock left" : !last.appliesToStock ? "REFERENCE ONLY — not applied to stock value" : row?.priceSet ? "applied" : "applied; newer stock has its own cost";
      } else {
        const row = centralRows.find((r) => r.productId === productId);
        onHand = row?.available ?? 0; shown = row?.unitCost ?? 0;
        status = onHand <= 0 ? "no stock left" : Math.abs(shown - last.unitCost) < 1e-6 ? "applied" : "applied; later stock averaged in";
      }
      current.push({ stock, product: last.product.name, lastSetOn: fmtDateInput(last.date), lastSet: last.unitCost, currency: last.currency, valuedAtNow: shown, onHand, status });

      // An Edit Product save that put the price back to an earlier figure. The old form could do this by itself (stale value); a person could also have meant it.
      list.forEach((c, i) => {
        if (c.notes === "Set from Edit Product" && list.slice(0, i).some((p) => Math.abs(p.previousUnitCost - c.unitCost) < 1e-9))
          reverted.push({ stock, product: c.product.name, date: fmtDateInput(c.date), from: c.previousUnitCost, backTo: c.unitCost, currency: c.currency });
      });

      for (const c of list) {
        const after = { gt: c.createdAt };
        const entry = { stock, product: c.product.name, priceDate: fmtDateInput(c.date), newPrice: c.unitCost, priceCurrency: c.currency };
        if (declarerId) {
          if (!c.appliesToStock) continue;
          const lines = await prisma.supplierPurchaseLine.findMany({ where: { productId, purchase: { declarerId, voidedAt: null, date: { lte: c.date }, createdAt: after } }, include: { purchase: { select: { date: true, invoiceNumber: true, currency: true } } } });
          const replay = lines.length ? await getDeclarerFifoResult(declarerId, productId) : null;
          for (const l of lines) recordedLater.push({ ...entry, record: `purchase ${l.purchase.invoiceNumber}`, dated: fmtDateInput(l.purchase.date), quantity: l.quantity, stillOnHand: replay?.layers.find((x) => x.refs.purchaseLineId === l.id)?.remaining ?? 0, ownUnitCost: l.unitCost, ownCurrency: l.purchase.currency });
          const other = [
            ...(await prisma.declarerOpeningStock.findMany({ where: { declarerId, productId, date: { lte: c.date }, createdAt: after } })).map((o) => ({ record: "opening goods", dated: fmtDateInput(o.date), quantity: o.quantity })),
            ...(await prisma.declarerStockAdjustment.findMany({ where: { declarerId, productId, quantity: { gt: 0 }, date: { lte: c.date }, createdAt: after } })).map((a) => ({ record: "stock adjustment", dated: fmtDateInput(a.date), quantity: a.quantity })),
          ];
          for (const o of other) recordedLater.push({ ...entry, ...o });
        } else if (central) {
          // A same-day purchase or dispatch was already ordered by its recording time; a goods receipt was not.
          const receipts = await prisma.stockReceipt.findMany({ where: { productId, branchId: central.id, date: { lte: c.date }, goodsReceipt: { status: "approved", createdAt: after, purchases: { none: { createdAt: { lte: c.createdAt } } } } } });
          for (const r of receipts) recordedLater.push({ ...entry, record: "goods received", dated: fmtDateInput(r.date), quantity: r.quantity });
          const lines = await prisma.supplierPurchaseLine.findMany({ where: { productId, purchase: { voidedAt: null, goodsReceiptId: null, declarerId: null, date: { lt: c.date }, createdAt: after } }, include: { purchase: { select: { date: true, invoiceNumber: true, currency: true } } } });
          for (const l of lines) recordedLater.push({ ...entry, record: `purchase ${l.purchase.invoiceNumber}`, dated: fmtDateInput(l.purchase.date), quantity: l.quantity, ownUnitCost: l.unitCost, ownCurrency: l.purchase.currency });
          const dispatched = await prisma.declarerDispatchLine.findMany({ where: { productId, dispatch: { status: "approved", date: { lt: c.date }, createdAt: after } }, include: { dispatch: { select: { date: true } } } });
          for (const l of dispatched) recordedLater.push({ ...entry, record: "declarer dispatch", dated: fmtDateInput(l.dispatch.date), quantity: l.quantity, ownUnitCost: l.unitCost, ownCurrency: l.currency });
          // Recorded before the change, approved after it: the stored Branch Stock cost was read at approval. It is history and is NOT rewritten.
          const branchOut = await prisma.branchGoodsDispatchLine.findMany({ where: { productId, dispatch: { status: "approved", createdAt: { lt: c.createdAt }, approvedAt: after } }, include: { dispatch: { select: { seq: true, date: true, approvedAt: true } } } });
          for (const l of branchOut) if (l.inventoryUnitCost != null && Math.abs(l.inventoryUnitCost - c.unitCost) < 1e-6) lateApproved.push({ ...entry, dispatch: l.dispatch.seq, dated: fmtDateInput(l.dispatch.date), quantity: l.quantity, storedUnitCost: l.inventoryUnitCost });
        }
      }
    }

    const section = (title: string, rows: object[]) => { console.log(`\n=== ${title} (${rows.length}) ===`); if (rows.length) console.table(rows); };
    console.log(`Price records: ${changes.length} (${changes.filter((c) => c.declarerId && !c.appliesToStock).length} declarer reference-only).`);
    section("Last price per stock and product", current);
    section("Reference-only prices on stock still held", current.filter((c) => (c as { status: string }).status.startsWith("REFERENCE")));
    section("Possible reversions through Edit Product (check with whoever saved them)", reverted);
    section("Recorded after a price change but dated on or before it — keeps its own cost under the 2026-12-07 rules (valuation differs from the old code)", recordedLater);
    section("Branch dispatches recorded before a change and approved after it, stored at the new price (history, not rewritten)", lateApproved);
    console.log("\nPrice attempts that were refused (including the old duplicate rejection) were never saved, so they cannot be listed.");
  } finally {
    await prisma.$disconnect();
  }
}
main().catch((e) => { console.error(e); process.exit(1); });
