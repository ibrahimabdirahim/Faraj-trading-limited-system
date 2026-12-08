// Shared by cleanup hooks: true when there is no local TEST database to clean — the setup then created nothing, so there is nothing to remove, and a
// `deleteMany` must neither fail the run (no database, as on a machine without Postgres) nor ever reach a database that is not a local test one.
import { prisma } from "../lib/db";

export async function noTestDatabase(): Promise<boolean> {
  const url = process.env.DATABASE_URL ?? "";
  if (!(/localhost|127\.0\.0\.1/.test(url) && /test/i.test(url))) return true;
  try {
    await prisma.$queryRaw`SELECT 1`;
    return false;
  } catch {
    return true;
  }
}

// A new transport / driver payment saves an exchange rate, taken from Finance; a freshly seeded database has none. Creates one only in that case and returns its cleanup.
export async function ensureFinanceRate(): Promise<() => Promise<void>> {
  if (await prisma.exchangeRate.findFirst({ select: { id: true } })) return async () => {};
  const row = await prisma.exchangeRate.create({ data: { rate: 2_000, effectiveAt: new Date("2026-01-01T00:00:00.000Z"), notes: "[test] fixture" } });
  return async () => { await prisma.exchangeRate.deleteMany({ where: { id: row.id } }); };
}
