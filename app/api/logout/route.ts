import { NextResponse, type NextRequest } from "next/server";
import { destroySession } from "@/lib/session";

// Nothing in the app calls this directly anymore (see logout()/logoutWithReason() in
// app/actions.ts, which use redirect() instead — no absolute URL to get wrong, since that
// mechanism navigates the browser relative to whatever origin it's already on, rather than
// requiring the server to build one). Kept as a defensive fallback in case anything external
// still posts here. Reads x-forwarded-host/x-forwarded-proto explicitly (verified req.nextUrl
// does NOT pick these up automatically) — behind a reverse proxy (e.g. Render), building the
// redirect from the raw request otherwise resolves to the proxy's internal host/port instead
// of the public one, sending the browser to an unreachable "localhost:<internal-port>/login".
export async function POST(req: NextRequest) {
  await destroySession();
  const proto = req.headers.get("x-forwarded-proto") ?? req.nextUrl.protocol.replace(":", "");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? req.nextUrl.host;
  return NextResponse.redirect(`${proto}://${host}/login`);
}
