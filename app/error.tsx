"use client";
import { useEffect } from "react";

// Catches any unexpected rendering/data error anywhere under app/ (login, the authenticated
// app shell, print) so the user never lands on Next's default error page. Deliberately never
// renders error.message or error.stack — those can contain Prisma internals (connection
// strings, query details) and are only ever sent to the console for debugging.
export default function ErrorBoundary({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", background: "var(--bg)", padding: 24 }}>
      <div className="card" style={{ maxWidth: 420, width: "100%", padding: 32, textAlign: "center" }}>
        <div style={{ fontSize: 40, marginBottom: 12 }} aria-hidden>⚠️</div>
        <h1 style={{ fontSize: 18, fontWeight: 700, marginBottom: 8, color: "var(--text)" }}>Something went wrong.</h1>
        <p style={{ fontSize: 13.5, color: "var(--muted)", marginBottom: 24 }}>
          An unexpected error occurred. You can try again, or return to the login page.
        </p>
        <div style={{ display: "flex", gap: 10, justifyContent: "center" }}>
          <button className="btn" onClick={() => reset()}>Try Again</button>
          {/* Hard navigation (not the client router) — reloads fresh from the server, so any
              stale client-side state that caused this error isn't carried over. */}
          <button className="btn btn-primary" onClick={() => { window.location.href = "/login"; }}>Go to Login</button>
        </div>
      </div>
    </div>
  );
}
