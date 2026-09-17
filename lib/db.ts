import { PrismaClient } from "@prisma/client";

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient };

// Prisma's own default connection pool size, absent an explicit `connection_limit`, is
// `num_physical_cpus * 2 + 1` — on a small container (Render's "starter" web service plan is
// often 0.5-1 vCPU) that can resolve to as few as 2-3 pooled connections. A single page load in
// this app (e.g. the Dashboard: layout.tsx's own waves + the page's own Promise.all +
// getDashboardOverview's 2 waves + 3 Suspense-streamed sections, each firing several queries)
// legitimately issues 20-30+ concurrent Prisma queries — with only 2-3 real connections, most of
// those queue for a free one instead of actually running in parallel, turning what the code
// already correctly wrote as "a couple of round trips" into many serialized batches. Configurable
// via DATABASE_CONNECTION_LIMIT (falls back to a fixed, generous-but-safe default) rather than
// hardcoded, so it can be tuned without a code change if the actual Postgres plan's own max
// connections ever needs a lower ceiling (2026-09-17 "why the seconds of delay" investigation).
function withConnectionLimit(url: string): string {
  if (!url || /[?&]connection_limit=/.test(url)) return url;
  const limit = process.env.DATABASE_CONNECTION_LIMIT || "15";
  return `${url}${url.includes("?") ? "&" : "?"}connection_limit=${limit}`;
}

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    log: process.env.NODE_ENV === "development" ? ["error"] : [],
    datasources: { db: { url: withConnectionLimit(process.env.DATABASE_URL ?? "") } },
  });

if (process.env.NODE_ENV !== "production") globalForPrisma.prisma = prisma;
