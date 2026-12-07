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
