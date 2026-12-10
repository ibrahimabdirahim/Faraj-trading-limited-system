import { NextResponse, type NextRequest } from "next/server";
import { prisma } from "@/lib/db";
import { evaluateSessionValidity } from "@/lib/session";
import { recordHeartbeat } from "@/lib/sessionLog";

// "This tab is still open." Deliberately NOT a server action and deliberately not getCurrentUser(): it must never extend the
// one-hour idle timeout, so it reads the session and writes only the usage history.
export async function POST(req: NextRequest) {
  // Same-origin only (the cookie is SameSite=Lax; this refuses anything the browser labels cross-site as well).
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return NextResponse.json({ ok: false }, { status: 403 });
  const token = req.cookies.get("faraj_session")?.value;
  if (!token) return NextResponse.json({ ok: false }, { status: 401 });
  const session = await prisma.session.findUnique({ where: { token }, include: { user: { select: { active: true, locked: true } } } });
  const now = new Date();
  if (!session || !evaluateSessionValidity(session, now).ok) return NextResponse.json({ ok: false }, { status: 401 });
  const active = req.nextUrl.searchParams.get("active") === "1";
  await recordHeartbeat(session, active, req.headers.get("user-agent") ?? "", now);
  return NextResponse.json({ ok: true });
}
