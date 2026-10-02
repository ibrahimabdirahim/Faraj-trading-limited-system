// Test-only: stubs the Next.js REQUEST context so server actions (app/actions.ts) can be called
// directly from a plain Node test — `cookies()` returns the chosen session token, `headers()` is
// empty, revalidate*/redirect are inert. Everything else (users, sessions, permissions, Prisma,
// advisory locks, audit rows) stays real. Import this module FIRST in a test file: Node resolves
// imports in source order, and a library that pulls in next/headers (lib/session.ts via
// lib/permissions.ts / lib/audit.ts) would otherwise capture the real module before the stub exists.
import Module from "node:module";

let token = "";
export function setSessionToken(t: string) { token = t; }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const M = Module as any;
const origLoad = M._load;
M._load = function (request: string, ...rest: unknown[]) {
  if (request === "next/headers") return { cookies: async () => ({ get: (n: string) => (n === "faraj_session" && token ? { value: token } : undefined), set() {}, delete() {}, getAll: () => [] }), headers: async () => ({ get: () => null }) };
  if (request === "next/cache") return { revalidatePath() {}, revalidateTag() {}, unstable_cache: (f: unknown) => f };
  if (request === "next/navigation") return { redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOT_FOUND"); }, useRouter: () => ({ push() {} }) };
  return origLoad.call(this, request, ...rest);
};
export function restoreNextStub() { M._load = origLoad; }
