// READ-ONLY reconciliation of the three independent "successful login" records, per user:
//   1. User.lastLoginAt                     (what User Management shows as "Last login")
//   2. latest AuditLog row, action = "login" (what the Audit Log shows)
//   3. latest LoginAttempt, success = true   (security telemetry written by login())
// Only SELECT-style reads (findMany / groupBy / count) — nothing is inserted, updated, deleted or migrated, and no backfill is attempted.
// Credentials, password hashes and session tokens are never selected or printed. Timestamps are shown in UTC and Africa/Lubumbashi.
// Usage (Render Shell):  npx tsx scripts/auditLoginReconcile.ts; echo "exit code: $?"
//   exit 0 = every user's available timestamps agree (or have no login history); 1 = at least one discrepancy.
import { prisma } from "../lib/db";
import { businessDateOfInstant, civilTimeInZone, DEFAULT_TIMEZONE } from "../lib/timezone";

const TOLERANCE_MS = 60_000; // the three rows are written by independent statements a few ms apart; 60 s is generous.
const TZ = DEFAULT_TIMEZONE; // Africa/Lubumbashi

type Status = "MATCH" | "LAST_LOGIN_WITHOUT_AUDIT" | "AUDIT_WITHOUT_LAST_LOGIN" | "LOGIN_ATTEMPT_WITHOUT_AUDIT" | "TIMESTAMP_MISMATCH" | "NO_LOGIN_HISTORY";

const utc = (d: Date | null) => (d ? d.toISOString() : "—");
const local = (d: Date | null) => (d ? `${businessDateOfInstant(d, TZ)} ${civilTimeInZone(d, TZ)} CAT` : "—");
const diffText = (a: Date | null, b: Date | null) => {
  if (!a || !b) return "—";
  const s = (a.getTime() - b.getTime()) / 1000;
  return `${s >= 0 ? "+" : "-"}${Math.abs(s).toFixed(s % 1 === 0 ? 0 : 1)}s`;
};
const within = (a: Date, b: Date) => Math.abs(a.getTime() - b.getTime()) <= TOLERANCE_MS;

type Classification = { status: Status; flags: Status[] };

// Pure: classifies one user from the three timestamps. `flags` lists EVERY applicable discrepancy (categories overlap); `status` is the primary one (first match in precedence order).
function classifyUser(lastLoginAt: Date | null, audit: Date | null, attempt: Date | null): Classification {
  const flags: Status[] = [];
  if (lastLoginAt && !audit) flags.push("LAST_LOGIN_WITHOUT_AUDIT");
  if (!lastLoginAt && audit) flags.push("AUDIT_WITHOUT_LAST_LOGIN");
  if (attempt && (!audit || attempt.getTime() > audit.getTime() + TOLERANCE_MS)) flags.push("LOGIN_ATTEMPT_WITHOUT_AUDIT");
  const present = [lastLoginAt, audit, attempt].filter((d): d is Date => !!d);
  if (present.length === 0) return { status: "NO_LOGIN_HISTORY", flags: [] };
  // Mismatch only among timestamps that BOTH exist (a missing one is already reported by a more specific status above).
  const pairs: [Date | null, Date | null][] = [[lastLoginAt, audit], [lastLoginAt, attempt], [audit, attempt]];
  if (pairs.some(([a, b]) => a && b && !within(a, b))) flags.push("TIMESTAMP_MISMATCH");
  return { status: flags[0] ?? "MATCH", flags };
}

(async () => {
  const url = process.env.DATABASE_URL ?? "";
  const m = /@([^/:]+)(?::\d+)?\/([^?]+)/.exec(url);
  console.log(`ENVIRONMENT: database "${m?.[2] ?? "?"}" on host "${m?.[1] ?? "?"}" ${/localhost|127\.0\.0\.1/.test(url) ? "(LOCAL)" : "(REMOTE — treat as production)"}   [credentials never printed]`);
  console.log(`Run at ${new Date().toISOString()} (UTC)   deployed commit: ${process.env.RENDER_GIT_COMMIT ? process.env.RENDER_GIT_COMMIT.slice(0, 7) : "unknown (RENDER_GIT_COMMIT not set)"}`);
  console.log(`READ-ONLY: SELECT/groupBy/count only. Tolerance ${TOLERANCE_MS / 1000}s. Times shown as UTC and ${TZ}.\n`);

  const [users, auditMax, attemptMax, totalAuditLogins, totalSuccessAttempts, orphanAuditLogins, orphanSuccessAttempts] = await Promise.all([
    prisma.user.findMany({ select: { id: true, username: true, email: true, lastLoginAt: true }, orderBy: { username: "asc" } }),
    prisma.auditLog.groupBy({ by: ["userId"], where: { action: "login", userId: { not: null } }, _max: { createdAt: true }, _count: { _all: true } }),
    prisma.loginAttempt.groupBy({ by: ["userId"], where: { success: true, userId: { not: null } }, _max: { createdAt: true }, _count: { _all: true } }),
    prisma.auditLog.count({ where: { action: "login" } }),
    prisma.loginAttempt.count({ where: { success: true } }),
    prisma.auditLog.count({ where: { action: "login", userId: null } }),
    prisma.loginAttempt.count({ where: { success: true, userId: null } }),
  ]);
  const auditBy = new Map(auditMax.map((r) => [r.userId as string, { at: r._max.createdAt, n: r._count._all }]));
  const attemptBy = new Map(attemptMax.map((r) => [r.userId as string, { at: r._max.createdAt, n: r._count._all }]));
  const userIds = new Set(users.map((u) => u.id));

  const counts: Record<Status, number> = { MATCH: 0, LAST_LOGIN_WITHOUT_AUDIT: 0, AUDIT_WITHOUT_LAST_LOGIN: 0, LOGIN_ATTEMPT_WITHOUT_AUDIT: 0, TIMESTAMP_MISMATCH: 0, NO_LOGIN_HISTORY: 0 };
  let withLast = 0, withAudit = 0, withAttempt = 0, attemptNewerThanAudit = 0, auditNewerThanLast = 0;
  const bad: string[] = [];

  console.log("=== PER USER (primary status; overlapping discrepancies are listed under 'also')");
  for (const u of users) {
    const A = auditBy.get(u.id)?.at ?? null, T = attemptBy.get(u.id)?.at ?? null, L = u.lastLoginAt;
    const { status, flags } = classifyUser(L, A, T);
    for (const f of flags) counts[f]++;
    if (status === "MATCH" || status === "NO_LOGIN_HISTORY") counts[status]++;
    if (L) withLast++;
    if (A) withAudit++;
    if (T) withAttempt++;
    if (T && A && T.getTime() > A.getTime() + TOLERANCE_MS) attemptNewerThanAudit++;
    if (A && L && A.getTime() > L.getTime() + TOLERANCE_MS) auditNewerThanLast++;
    if (status !== "MATCH" && status !== "NO_LOGIN_HISTORY") bad.push(u.username ?? u.email);
    const also = flags.length > 1 ? `   also: ${flags.slice(1).join(", ")}` : "";
    console.log(`  ${(u.username ?? u.email).padEnd(28)} ${status}${also}`);
    console.log(`      user id         ${u.id}`);
    console.log(`      lastLoginAt     ${utc(L)} | ${local(L)}`);
    console.log(`      latest audit    ${utc(A)} | ${local(A)}   (${auditBy.get(u.id)?.n ?? 0} login rows)   Δ vs lastLoginAt ${diffText(A, L)}`);
    console.log(`      latest attempt  ${utc(T)} | ${local(T)}   (${attemptBy.get(u.id)?.n ?? 0} success rows)   Δ vs lastLoginAt ${diffText(T, L)}   Δ vs audit ${diffText(T, A)}`);
  }

  // Rows whose userId points at no existing user (the FK is onDelete: SetNull, so a deleted user leaves userId = null; a groupBy key not in User would be a data-integrity problem).
  const danglingAuditKeys = [...auditBy.keys()].filter((k) => !userIds.has(k)).length;
  const danglingAttemptKeys = [...attemptBy.keys()].filter((k) => !userIds.has(k)).length;

  console.log("\n=== SUMMARY (categories OVERLAP: one user can be counted under several, e.g. LAST_LOGIN_WITHOUT_AUDIT and LOGIN_ATTEMPT_WITHOUT_AUDIT)");
  console.log(`  Total users examined ............................ ${users.length}`);
  console.log(`  Users with lastLoginAt .......................... ${withLast}`);
  console.log(`  Users with successful login audit events ........ ${withAudit}   (audit rows total: ${totalAuditLogins})`);
  console.log(`  Users with successful login attempts ............ ${withAttempt}   (attempt rows total: ${totalSuccessAttempts})`);
  console.log(`  Matching users (MATCH) .......................... ${counts.MATCH}`);
  console.log(`  Missing audit events (LAST_LOGIN_WITHOUT_AUDIT) . ${counts.LAST_LOGIN_WITHOUT_AUDIT}`);
  console.log(`  Missing Last Login (AUDIT_WITHOUT_LAST_LOGIN) ... ${counts.AUDIT_WITHOUT_LAST_LOGIN}`);
  console.log(`  Attempt without audit (LOGIN_ATTEMPT_WITHOUT_AUDIT) ${counts.LOGIN_ATTEMPT_WITHOUT_AUDIT}`);
  console.log(`  Timestamp mismatches (> ${TOLERANCE_MS / 1000}s) .................... ${counts.TIMESTAMP_MISMATCH}`);
  console.log(`  Users with no login history ..................... ${counts.NO_LOGIN_HISTORY}`);
  console.log(`  Login audit rows with NO matching user .......... ${orphanAuditLogins}${danglingAuditKeys ? ` (+${danglingAuditKeys} dangling user ids)` : ""}`);
  console.log(`  Successful attempts with NO matching user ....... ${orphanSuccessAttempts}${danglingAttemptKeys ? ` (+${danglingAttemptKeys} dangling user ids)` : ""}`);
  console.log(`  Login attempts NEWER than latest audit login .... ${attemptNewerThanAudit}`);
  console.log(`  Audit login events NEWER than lastLoginAt ....... ${auditNewerThanLast}`);
  if (bad.length) console.log(`\n  Users needing attention: ${bad.join(", ")}`);
  console.log("\nNothing was written. Historical gaps are reported, never back-filled or estimated.");

  await prisma.$disconnect();
  process.exit(bad.length ? 1 : 0);
})().catch(async (e) => {
  console.error("auditLoginReconcile failed:", e instanceof Error ? e.message : String(e));
  await prisma.$disconnect().catch(() => {});
  process.exit(2);
});
