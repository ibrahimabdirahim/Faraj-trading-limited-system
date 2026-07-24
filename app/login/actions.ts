"use server";
import bcrypt from "bcryptjs";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { prisma } from "@/lib/db";
import { createSession, isDatabaseConnectionError } from "@/lib/session";

const MAX_FAILED_ATTEMPTS = 10;

async function recordAttempt(identifier: string, userId: string | null, success: boolean, reason: string) {
  const ua = (await headers()).get("user-agent") ?? "";
  await prisma.loginAttempt.create({ data: { email: identifier, userId, success, reason, userAgent: ua } });
}

export type LoginResult = { ok: false; error: string } | { ok: true };

// Accepts either the account's email or its username in the same field — both are unique
// columns on User, so a case-insensitive OR lookup resolves to exactly one account either way.
export async function login(identifier: string, password: string, remember: boolean): Promise<LoginResult> {
  identifier = identifier.trim().toLowerCase();
  if (!identifier || !password) return { ok: false, error: "Enter your username or email and password." };

  try {
    // Only the columns actually needed to authenticate — the full row (branch/permission
    // relations, etc.) is fetched later, once, by getCurrentUser() after redirect.
    const user = await prisma.user.findFirst({
      where: { OR: [{ email: identifier }, { username: identifier }] },
      select: { id: true, passwordHash: true, locked: true, active: true, failedLoginAttempts: true },
    });
    if (!user) {
      await recordAttempt(identifier, null, false, "no_such_user");
      return { ok: false, error: "Incorrect username/email or password." };
    }
    if (user.locked) {
      await recordAttempt(identifier, user.id, false, "locked");
      return { ok: false, error: "This account is locked. Contact your administrator." };
    }
    if (!user.active) {
      await recordAttempt(identifier, user.id, false, "inactive");
      return { ok: false, error: "This account is inactive. Contact your administrator." };
    }

    const ok = await bcrypt.compare(password, user.passwordHash);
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

    // Authenticated. The success-bookkeeping writes (resetting the failed-attempt counter,
    // logging the attempt, creating the session) are all independent of one another — run them
    // concurrently so the redirect fires as soon as the slowest one finishes, not after all three
    // in sequence.
    await Promise.all([
      prisma.user.update({ where: { id: user.id }, data: { failedLoginAttempts: 0, lastLoginAt: new Date() } }),
      recordAttempt(identifier, user.id, true, "password_ok"),
      createSession(user.id, remember),
    ]);
  } catch (err) {
    if (!isDatabaseConnectionError(err)) throw err;
    // Never surface the raw Prisma message (connection strings, internals) to the user.
    return { ok: false, error: "Unable to reach the server right now. Please try again in a moment." };
  }
  redirect("/");
}
