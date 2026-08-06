import "server-only";
import { headers } from "next/headers";
import { prisma } from "./db";

// The single shared audit-writing layer — was three separate copies (app/actions.ts's own
// requestMeta/actorRole/audit/auditChange, plus app/login/actions.ts's own hand-rolled
// IP/UA-reading in recordAttempt). Moved here so Server Actions (app/actions.ts,
// app/login/actions.ts) and plain Route Handlers (the report export routes under
// app/api/reports/[type]/* and app/api/export) can all write to the same AuditLog table through
// the same code, instead of each recording IP/UA/role slightly differently or not at all.

// IP/user-agent are pulled from request headers, not passed in by callers — every audit() call
// site would otherwise need its own boilerplate to fetch and thread them through. x-forwarded-for
// is checked first (this app runs behind a reverse proxy in most real deployments; its own first
// hop is the real client), falling back to x-real-ip, then empty when neither is present (a
// background/non-request context, if one ever calls this).
export async function requestMeta(): Promise<{ ip: string; ua: string }> {
  const h = await headers();
  const forwarded = h.get("x-forwarded-for");
  const ip = (forwarded ? forwarded.split(",")[0].trim() : "") || h.get("x-real-ip") || "";
  return { ip, ua: h.get("user-agent") ?? "" };
}

// The actor's role NAME at the time of the action, not a live relation — an audit trail should
// reflect what was true when the action happened even if the user's role changes later.
export async function actorRole(userId: string): Promise<string> {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { roleRef: { select: { name: true } } } });
  return u?.roleRef?.name ?? "";
}

export async function audit(userId: string, action: string, entity: string, detail: string, targetUserId?: string, branchName?: string) {
  const [{ ip, ua }, role] = await Promise.all([requestMeta(), actorRole(userId)]);
  await prisma.auditLog.create({ data: { userId, action, entity, detail, targetUserId, branchName, ipAddress: ip, userAgent: ua, role } });
}

// Same as audit(), but also records a structured before/after snapshot (JSON field:value
// maps) rather than only the free-text summary — for actions where "what exactly changed" is
// the whole point (e.g. editing a Currency Conversion). `previous: null` reads as a creation
// (nothing existed before); both null means there's nothing meaningful to diff.
export async function auditChange(userId: string, action: string, entity: string, detail: string, previous: Record<string, unknown> | null, next: Record<string, unknown> | null) {
  const [{ ip, ua }, role] = await Promise.all([requestMeta(), actorRole(userId)]);
  await prisma.auditLog.create({
    data: {
      userId, action, entity, detail, ipAddress: ip, userAgent: ua, role,
      previousValues: previous ? JSON.stringify(previous) : null,
      newValues: next ? JSON.stringify(next) : null,
    },
  });
}
