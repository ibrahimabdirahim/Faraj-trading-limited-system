// Production-readiness closure (2026-09-24): security headers.
// Static headers (next.config.ts) stay exactly as before; HSTS is added by the proxy only on a
// response whose request arrived over HTTPS, so the documented plain-HTTP LAN deployment and local
// development never receive it, while a Render (TLS-terminated) deployment does.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { hstsHeaderValue, HSTS_MAX_AGE_SECONDS } from "../lib/securityHeaders";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

describe("HSTS — conditional on the request's own protocol", () => {
  test("https → one-year max-age, no includeSubDomains, no preload; http / missing → no header", () => {
    assert.equal(HSTS_MAX_AGE_SECONDS, 31536000);
    assert.equal(hstsHeaderValue("https"), "max-age=31536000");
    assert.doesNotMatch(hstsHeaderValue("https")!, /includeSubDomains|preload/);
    for (const p of ["http", "", null, undefined, "HTTPS "]) assert.equal(hstsHeaderValue(p), null, String(p));
  });
  test("the proxy derives the protocol exactly as the Secure-cookie logic does and sets the header only when the value is non-null; sw.js exemption intact", () => {
    const proxy = read("proxy.ts");
    assert.match(proxy, /import \{ hstsHeaderValue \} from "@\/lib\/securityHeaders";/);
    assert.match(proxy, /const hsts = hstsHeaderValue\(request\.headers\.get\("x-forwarded-proto"\) \?\? request\.nextUrl\.protocol\.replace\(":", ""\)\);\s*if \(hsts\) response\.headers\.set\("Strict-Transport-Security", hsts\);/);
    assert.match(read("lib/session.ts"), /secure: proto === "https"/);
    assert.match(proxy, /matcher: \["\/\(\(\?!api\|_next\/static\|_next\/image\|favicon\.ico\|sw\\\\\.js\|/);
    assert.match(proxy, /response\.headers\.set\("Cache-Control", "no-store, must-revalidate"\);/);
  });
});

describe("static security headers are untouched", () => {
  test("CSP, X-Frame-Options DENY, nosniff, Referrer-Policy and Permissions-Policy remain in next.config.ts; no unconditional HSTS there", () => {
    const cfg = read("next.config.ts");
    for (const h of ['{ key: "Content-Security-Policy", value: CSP }', '{ key: "X-Frame-Options", value: "DENY" }', '{ key: "X-Content-Type-Options", value: "nosniff" }', '{ key: "Referrer-Policy", value: "strict-origin-when-cross-origin" }', '{ key: "Permissions-Policy", value: "camera=(), microphone=(self), geolocation=(), payment=(), usb=()" }']) assert.ok(cfg.includes(h), h);
    assert.match(cfg, /"default-src 'self'"[\s\S]*"frame-ancestors 'none'"[\s\S]*"form-action 'self'"[\s\S]*"object-src 'none'"/);
    assert.doesNotMatch(cfg, /Strict-Transport-Security/);
  });
});
