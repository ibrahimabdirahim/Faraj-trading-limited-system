import type { Prisma } from "@prisma/client";
import { convertOneWay } from "./currencySettlementMath";

// Transport per product line (2026-09-21). Each Supplier Purchase / Declarer Dispatch line carries
// its own `transportCost` (a line amount, not per unit). The MONEY OWED is still exactly one
// Transport row per source — the one flagged `lineAllocated` — whose amount is the sum of those
// line values. Everything downstream (TransportPayment, the Transport payable report, Available
// Cash) keeps reading that one row exactly as before, so nothing is counted twice and no
// per-line obligations exist to pay individually. Standalone Transport rows (the truck icon, or
// rows recorded before per-line transport existed) are never read or touched here.

export type LineTransportMeta = { transporterName: string; currency: string };
export type LineTransportSource = { purchaseId: string } | { dispatchId: string };
export type LineTransportResult = { action: "created" | "updated" | "removed"; transporterName: string; amount: number; currency: string };

export class LineTransportError extends Error {}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function lineTransportTotal(lines: { transportCost?: number | null }[]): number {
  return round2(lines.reduce((a, l) => a + (Number(l.transportCost) || 0), 0));
}
// Per-unit entry (2026-09-25 "Declarer Dispatch transport must multiply by quantity"): the Declarer
// Dispatch form asks for transport PER UNIT, and THIS is the one place that turns it into the
// line's stored amount — transportCost = quantity × transportPerUnit — so the client-side preview
// and the server-side save can never disagree. The stored field stays a line amount (nothing
// downstream changes); a caller that still sends a line amount (`transportCost`, no per-unit) is
// honoured exactly as before.
export function lineTransportFromPerUnit(quantity: number, transportPerUnit: number): number {
  const q = Number(quantity) || 0, r = Number(transportPerUnit) || 0;
  return round2(q * r);
}
export function resolveLineTransportAmount(line: { quantity: number; transportCost?: number | null; transportPerUnit?: number | null }): number {
  if (line.transportPerUnit != null) return lineTransportFromPerUnit(line.quantity, line.transportPerUnit);
  return round2(Number(line.transportCost) || 0);
}

// The inverse, for DISPLAY / EDIT reconstruction only: a stored LINE amount shown back as its
// per-unit figure (amount ÷ quantity). Rounded to 4 dp when that still multiplies back to the
// exact stored amount (the normal case), otherwise full precision — so re-saving an untouched
// historical line through lineTransportFromPerUnit stores the SAME amount, never a rounded one.
// 0 when there is no amount or no quantity. Stored data is never rewritten by this.
export function lineTransportPerUnit(transportCost: number | null | undefined, quantity: number): number {
  const amount = Number(transportCost) || 0, q = Number(quantity) || 0;
  if (!(amount > 0) || !(q > 0)) return 0;
  const exact = amount / q;
  const rounded = Number(exact.toFixed(4));
  return lineTransportFromPerUnit(q, rounded) === round2(amount) ? rounded : exact;
}

// A line's transport expressed in the table's own `currency` so it can be added to that line's
// Value: unchanged when both currencies match, otherwise through the same canonical convertOneWay
// every other conversion here uses. null = it can't be expressed (no rate) — never guessed.
export function transportInCurrency(amount: number, transportCurrency: "CDF" | "USD", currency: "CDF" | "USD", rate: number | null): number | null {
  if (amount === 0 || transportCurrency === currency) return amount;
  return convertOneWay(amount, transportCurrency, rate);
}

export function validateLineTransport(lines: { transportCost?: number | null; transportPerUnit?: number | null }[], meta?: LineTransportMeta): string | null {
  for (const l of lines) {
    const t = l.transportCost;
    if (t != null && (!Number.isFinite(t) || t < 0)) return "Transport can't be negative.";
    const r = l.transportPerUnit;
    if (r != null && (!Number.isFinite(r) || r < 0)) return "Transport per unit can't be negative.";
  }
  if (meta && meta.currency !== "CDF" && meta.currency !== "USD") return "Transport currency must be CDF or USD.";
  return null;
}

// For a save made by someone who may not record transport (the form never shows them the column,
// so it sends no transport at all): each new line keeps the allocation its product already had,
// instead of a save they can't even see silently zeroing it.
export function carryOverLineTransport<T extends { productId?: string | null; productName?: string }>(
  existing: { productId: string | null; productName?: string; transportCost: number }[], next: T[],
): (T & { transportCost: number })[] {
  const keyOf = (l: { productId?: string | null; productName?: string }) => l.productId || `name:${(l.productName ?? "").trim().toLowerCase()}`;
  const remaining = new Map<string, number[]>();
  for (const l of existing) remaining.set(keyOf(l), [...(remaining.get(keyOf(l)) ?? []), l.transportCost]);
  return next.map((l) => ({ ...l, transportCost: remaining.get(keyOf(l))?.shift() ?? 0 }));
}

// Same value as LOCK.CREATE_DEDUP (lib/txRetry.ts). Not imported: this file is also bundled into client components and txRetry pulls in Prisma.
const CREATE_DEDUP_LOCK_CLASS = 6;

// Makes the source's one line-allocated Transport row equal `total`. Call inside the same
// transaction that saves the source's lines, so the lines and the obligation can never disagree.
export async function syncLineTransport(
  tx: Prisma.TransactionClient, source: LineTransportSource, total: number, meta: LineTransportMeta, date: Date, userId: string,
): Promise<LineTransportResult | null> {
  const sourceWhere = "purchaseId" in source ? { purchaseId: source.purchaseId } : { dispatchId: source.dispatchId };
  // One writer per source at a time (2026-10-30 transport audit): the "at most ONE line-allocated Transport per source" rule is application-level
  // (no partial unique index), so two concurrent saves that both found no obligation could each create one and the source would be counted twice.
  // Serialising the find-then-create/update on the source id closes that window without a schema change.
  const sourceKey = "purchaseId" in source ? `line-transport:${source.purchaseId}` : `line-transport:${source.dispatchId}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${CREATE_DEDUP_LOCK_CLASS}::int, hashtext(${sourceKey}))`;
  const existing = await tx.transport.findFirst({ where: { ...sourceWhere, lineAllocated: true }, include: { payments: { select: { amount: true } } } });
  const transporterName = meta.transporterName?.trim() || "";
  const amount = round2(total);

  if (!existing) {
    if (amount <= 0) return null;
    await tx.transport.create({ data: { ...sourceWhere, lineAllocated: true, transporterName, amount, currency: meta.currency, date, createdById: userId } });
    return { action: "created", transporterName, amount, currency: meta.currency };
  }

  const paid = round2(existing.payments.reduce((a, p) => a + p.amount, 0));
  if (paid > 0 && meta.currency !== existing.currency) throw new LineTransportError(`Transport payments have already been recorded in ${existing.currency} — the transport currency can't be changed.`);
  if (amount < paid) throw new LineTransportError(`Transport of ${paid} ${existing.currency} has already been paid — the products' transport can't total less than that.`);
  if (amount <= 0) {
    await tx.transport.delete({ where: { id: existing.id } });
    return { action: "removed", transporterName: existing.transporterName, amount: existing.amount, currency: existing.currency };
  }
  if (amount === existing.amount && transporterName === existing.transporterName && meta.currency === existing.currency) return null;
  await tx.transport.update({ where: { id: existing.id }, data: { amount, transporterName, currency: meta.currency } });
  return { action: "updated", transporterName, amount, currency: meta.currency };
}
