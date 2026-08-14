// A simple in-memory sliding-window-ish rate limiter — fine for this app's actual deployment
// shape (a single Render web service instance, not serverless/multi-region), and cheap: no
// Redis or other shared store to run. Resets on every redeploy/restart, which is an acceptable
// tradeoff for what this guards against (login-flood volume hitting the database), not a
// security boundary on its own — password verification, account lockout, and permission checks
// already are that. Would need a shared store (e.g. Redis) if this app ever runs as more than
// one instance behind a load balancer, since each instance would otherwise count independently.
const buckets = new Map<string, { count: number; resetAt: number }>();

// Sweeps expired buckets so this Map can't grow forever across a long-running process — only
// worth the O(n) walk once the map has actually grown large, not on every single check.
function sweep(now: number) {
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

// Fixed-window limiter: `limit` attempts per `windowMs` per `key` (typically "purpose:ip").
// Returns ok:true and bumps the count, or ok:false with how many seconds until the window
// resets. Deliberately simple (fixed window, not a true sliding log) — good enough to blunt a
// flood without needing to track individual timestamps per key.
export function checkRateLimit(key: string, limit: number, windowMs: number): { ok: true } | { ok: false; retryAfterSeconds: number } {
  const now = Date.now();
  if (buckets.size > 10_000) sweep(now);
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true };
  }
  if (bucket.count >= limit) {
    return { ok: false, retryAfterSeconds: Math.ceil((bucket.resetAt - now) / 1000) };
  }
  bucket.count += 1;
  return { ok: true };
}
