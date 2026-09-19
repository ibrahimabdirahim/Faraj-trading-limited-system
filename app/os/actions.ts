"use server";
import bcrypt from "bcryptjs";
import { Prisma } from "@prisma/client";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { createSession, isDatabaseConnectionError } from "@/lib/session";
import { requestMeta, audit } from "@/lib/audit";
import { checkRateLimit } from "@/lib/rateLimit";
import { createPerfRecorder } from "@/lib/perfMonitor";

const MAX_FAILED_ATTEMPTS = 10;
// Per-account lockout (below) stops brute-forcing ONE known account, but does nothing to stop a
// flood of attempts spread across many identifiers (real or made up) from the same source — each
// one still costs a full user lookup + bcrypt compare against DUMMY_HASH. This bounds that
// volume by source IP, independent of which identifier is being tried.
const LOGIN_RATE_LIMIT = 20;
const LOGIN_RATE_WINDOW_MS = 60_000;

// A fixed, valid bcrypt hash with no corresponding real password — compared against on every
// "no such user" path so that branch takes roughly the same time as a real bad-password check
// (which always calls bcrypt.compare). Without this, a nonexistent username returns measurably
// faster than a wrong password for a real one, letting an attacker enumerate valid
// usernames/emails purely from response timing even though the error text is identical.
const DUMMY_HASH = "$2a$10$CwTycUXWue0Thq9StjUM0uJ8T.9jJ1v/1LQFzwGiZQhqOMkS4V.4a";

// Every attempt (success/fail/reason) lands in LoginAttempt regardless of outcome — this is the
// security/lockout telemetry table, distinct from AuditLog's "successful business actions" trail
// (see login()'s own success branch below, which additionally calls audit()).
async function recordAttempt(identifier: string, userId: string | null, success: boolean, reason: string) {
  const { ip, ua } = await requestMeta();
  await prisma.loginAttempt.create({ data: { email: identifier, userId, success, reason, userAgent: ua, ipAddress: ip } });
}

export type LoginResult = { ok: false; error: string } | { ok: true };

// Development-only trace of WHERE in the flow a login attempt landed (never logs the password,
// the password hash, or any secret) — closes a real gap: before this, an exception thrown from
// anywhere in login() that ISN'T classified as a database-connection error (see
// isDatabaseConnectionError) propagated to the client with zero server-side record of which stage
// it happened at, surfacing to the user only as LoginForm.tsx's generic "Unable to sign in. Please
// try again later." with nothing in the server logs to diagnose it by. Gated on NODE_ENV so this
// never runs in production.
function authDebug(stage: string, detail: Record<string, unknown>) {
  if (process.env.NODE_ENV === "production") return;
  console.log(`AUTH_DEBUG [${stage}]`, detail);
}

// Accepts either the account's email or its username in the same field — both are unique
// columns on User, so a case-insensitive OR lookup resolves to exactly one account either way.
export async function login(identifier: string, password: string, remember: boolean): Promise<LoginResult> {
  // Perf instrumentation (2026-09-16 "Performance Root-Cause Investigation — Login + Button
  // Clicks") — timing markers only, zero behavior change. perf.finish() is called just before the
  // redirect() call below (code after a thrown redirect never runs), so this captures the SUCCESS
  // path's real stage timing — what "click login -> dashboard" actually waits on; any
  // early-return/error path is simply left unrecorded. See lib/perfMonitor.ts's own comment for
  // why this is a safe, schema-free, admin-only-readable in-memory ring buffer, not a new DB
  // table.
  const perf = createPerfRecorder("login");

  identifier = identifier.trim().toLowerCase();
  if (!identifier || !password) return { ok: false, error: "Enter your username or email and password." };

  const { ip } = await requestMeta();
  const rateLimit = checkRateLimit(`login:${ip || "unknown"}`, LOGIN_RATE_LIMIT, LOGIN_RATE_WINDOW_MS);
  if (!rateLimit.ok) {
    return { ok: false, error: `Too many login attempts. Please wait ${rateLimit.retryAfterSeconds}s and try again.` };
  }

  try {
    // Only the columns actually needed to authenticate — the full row (branch/permission
    // relations, etc.) is fetched later, once, by getCurrentUser() after redirect.
    const user = await perf.stage("user lookup", () => prisma.user.findFirst({
      where: { OR: [{ email: identifier }, { username: identifier }] },
      select: { id: true, passwordHash: true, locked: true, active: true, failedLoginAttempts: true },
    }));
    authDebug("user_lookup", { found: !!user });
    if (!user) {
      await Promise.all([bcrypt.compare(password, DUMMY_HASH), recordAttempt(identifier, null, false, "no_such_user")]);
      return { ok: false, error: "Incorrect username/email or password." };
    }
    if (user.locked) {
      authDebug("status_check", { locked: true });
      await recordAttempt(identifier, user.id, false, "locked");
      return { ok: false, error: "This account is locked. Contact your administrator." };
    }
    if (!user.active) {
      authDebug("status_check", { active: false });
      await recordAttempt(identifier, user.id, false, "inactive");
      return { ok: false, error: "This account is inactive. Contact your administrator." };
    }

    const ok = await perf.stage("password verification (bcrypt)", () => bcrypt.compare(password, user.passwordHash));
    authDebug("password_verification", { ok });
    if (!ok) {
      const attempts = user.failedLoginAttempts + 1;
      const willLock = attempts >= MAX_FAILED_ATTEMPTS;
      // Independent writes (the failed-attempt counter and the attempt log entry don't depend
      // on each other) — run them together instead of one after another.
      await Promise.all([
        prisma.user.update({
          where: { id: user.id },
          data: willLock
            ? { failedLoginAttempts: attempts, locked: true, lockedAt: new Date(), lockReason: "Too many failed login attempts" }
            : { failedLoginAttempts: attempts },
        }),
        recordAttempt(identifier, user.id, false, willLock ? "bad_password_locked" : "bad_password"),
      ]);
      return { ok: false, error: willLock ? "Too many failed attempts — this account is now locked. Contact your administrator." : "Incorrect username/email or password." };
    }

    // Authenticated. The failed-attempt-counter reset, attempt log, and session creation are all
    // required before the redirect (the session cookie must exist, and the counters must be
    // consistent, before the browser lands on an authenticated page) — run them concurrently so
    // the redirect fires as soon as the slowest one finishes, not after all three in sequence.
    await perf.stage("session creation (parallel writes)", () => Promise.all([
      prisma.user.update({ where: { id: user.id }, data: { failedLoginAttempts: 0, lastLoginAt: new Date() } }),
      recordAttempt(identifier, user.id, true, "password_ok"),
      createSession(user.id, remember),
    ]));
    authDebug("session_creation", { ok: true });
    // The AuditLog entry is NOT awaited here, deliberately — audit()'s own role lookup
    // (actorRole) is a second, sequential DB round trip on top of the write itself, and unlike
    // the three writes above, nothing downstream needs it to exist before the user sees the
    // dashboard. Fired off in the background instead of on the critical login path; errors are
    // swallowed since a missed audit row isn't worth failing (or slowing) a successful login over.
    void audit(user.id, "login", "User", "Signed in").catch(() => {});
  } catch (err) {
    if (!isDatabaseConnectionError(err)) {
      // This is the exact gap that used to make a non-connection failure here indistinguishable
      // from any other cause once it reached the client (LoginForm.tsx's catch-all just shows
      // "Unable to sign in. Please try again later." with no detail) — log enough to diagnose it
      // (error type/code/message only, never the password or any secret) before rethrowing.
      const code = err instanceof Prisma.PrismaClientKnownRequestError ? err.code : undefined;
      authDebug("unexpected_error", { name: err instanceof Error ? err.constructor.name : typeof err, code, message: err instanceof Error ? err.message : String(err) });
      throw err;
    }
    authDebug("database_connection_error", { name: err instanceof Error ? err.constructor.name : typeof err });
    // Never surface the raw Prisma message (connection strings, internals) to the user.
    return { ok: false, error: "Unable to reach the server right now. Please try again in a moment." };
  }
  // The client-side Router Cache keys purely on URL, not on who's authenticated — it has no
  // idea a *different* session now owns this browser tab. Without this, a tab that previously
  // rendered (app)/layout.tsx (and its Sidebar/nav) for an earlier session on this same device
  // (a different user, or this same user before their old session expired) can replay that
  // stale nav/permissions after this brand-new login, instead of fetching this user's real
  // role/permissions fresh. Busting the whole authenticated subtree here (via /dashboard, which
  // shares (app)/layout.tsx with every other authenticated route) — not just the page the user
  // lands on — is what actually fixes the "same account, different laptop/tab" nav
  // inconsistency, since the stale entry could be any page under (app).
  revalidatePath("/dashboard", "layout");
  perf.finish();
  redirect("/dashboard");
}
