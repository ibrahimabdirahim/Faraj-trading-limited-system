// 2026-10-02 "Temporarily replace Faraj AI with a Coming Soon message". The Faraj AI button stays
// where it is for every role, but opens a Coming Soon notice instead of the chat; the chat, its
// actions, provider code and settings are untouched and come back by flipping one flag.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { FARAJ_AI_CHAT_ENABLED } from "../lib/featureFlags";

const root = path.join(__dirname, "..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
const code = (f: string) => read(f).split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");

describe("Faraj AI — Coming Soon notice", () => {
  test("the flag is off: the Topbar button (every role — it is rendered unconditionally) opens the notice, never the chat panel; the panel code path stays behind the flag", () => {
    assert.equal(FARAJ_AI_CHAT_ENABLED, false);
    const tb = code("components/layout/Topbar.tsx");
    assert.match(tb, /import FarajAIComingSoon from "@\/components\/layout\/FarajAIComingSoon";/);
    assert.match(tb, /\{FARAJ_AI_CHAT_ENABLED\s*\? everOpened && <FarajAIPanel userName=\{userName\} open=\{open\} onClose=\{\(\) => setOpen\(false\)\} \/>\s*: open && <FarajAIComingSoon onClose=\{\(\) => setOpen\(false\)\} \/>\}/);
    assert.match(tb, /<button type="button"[^>]*aria-label="Faraj AI" aria-haspopup="dialog" aria-expanded=\{open\} onClick=\{\(\) => \{ setOpen\(true\); setEverOpened\(true\); \}\}/, "a plain button toggling local state — no navigation, no form");
    const menuStart = tb.indexOf("function FarajAIMenu("); const menuEnd = tb.indexOf("\nfunction ", menuStart + 10);
    assert.doesNotMatch(tb.slice(menuStart, menuEnd > 0 ? menuEnd : undefined), /router\.|href=|<form|<Link|window\.location|redirect\(/, "the Faraj AI trigger never navigates");
    assert.match(tb, /<FarajAIMenu userName=\{userName\} \/>/, "mounted for every role, no role check");
    const mounts = [...fs.readdirSync(path.join(root, "components/layout")), ...fs.readdirSync(path.join(root, "app"))].length;
    assert.ok(mounts > 0);
    const others = execSync("grep -rl 'FarajAIPanel' app components lib", { cwd: root }).toString().trim().split("\n").filter((f) => !/FarajAIPanel\.tsx$|Topbar\.tsx$/.test(f));
    for (const f of others) assert.doesNotMatch(code(f), /<FarajAIPanel/, `${f}: no other visible entry point mounts the chat`);
  });
  test("the notice is a TRUE modal over the current page: portalled into <body> (the Topbar's backdrop-filter would otherwise trap a fixed overlay), full-viewport fixed backdrop with blur at z-index 100 above topbar/sidebar/dropdowns, centred; no navigation", () => {
    const c = read("components/layout/FarajAIComingSoon.tsx");
    assert.match(c, /import \{ createPortal \} from "react-dom";/); assert.match(c, /return createPortal\(\s*<Modal/); assert.match(c, /document\.body,\s*\);/);
    assert.match(c, /if \(typeof document === "undefined"\) return null;/, "SSR-safe");
    assert.doesNotMatch(code("components/layout/FarajAIComingSoon.tsx"), /useRouter|router\.|<Link|href=|window\.location|redirect\(|<form/);
    const css = read("app/globals.css");
    assert.match(css, /^\.overlay\{position:fixed;inset:0;z-index:100;background:rgba\(10,15,13,\.55\);backdrop-filter:blur\(4px\);/m);
    assert.match(css, /^\.overlay\{[^}]*display:flex[^}]*justify-content:center/m, "centred horizontally"); assert.match(css, /\.overlay:has\(\.fai-soon\)\{align-items:center\}/, "and vertically, scoped to this notice");
    assert.match(css, /^\.topbar\{position:sticky;top:0;z-index:40;/m); assert.match(css, /\.topbar\{\s*position:fixed; top:0; left:0; right:0; z-index:60;/, "mobile topbar is 60 — still under the overlay's 100");
    assert.match(css, /backdrop-filter:saturate\(150%\) blur\(12px\)/, "the containing-block trigger this portal works around is still there");
    const modal = read("components/shared/Modal.tsx");
    assert.match(modal, /onMouseDown=\{\(e\) => \{ if \(e\.target === e\.currentTarget\) onClose\(\); \}\}/, "backdrop click closes, inside clicks don't");
    assert.match(modal, /document\.body\.style\.overflow = "hidden"/); assert.match(modal, /document\.body\.style\.overflow = prevOverflow/, "background scroll locked while open, restored on close");
  });
  test("the notice: the exact message, a Coming Soon badge, an AI illustration, a Close button and a top-right X; built on the shared accessible Modal; no AI request, action or configuration anywhere in it", () => {
    const c = read("components/layout/FarajAIComingSoon.tsx");
    for (const s of ["Faraj AI — Coming Soon", "We&apos;re working on the next version of Faraj AI.", "A smarter, more powerful AI experience is coming soon to help you work more efficiently across Faraj OS.", "Stay tuned. Faraj AI is currently under development.", 'className="fai-soon-badge"', 'className="fai-soon-art"', ">Close</button>"]) assert.ok(c.includes(s), s);
    assert.match(c, /import Modal from "@\/components\/shared\/Modal";/); assert.match(c, /<Modal icon="spark" title="Faraj AI" maxWidth=\{520\} onClose=\{onClose\}/);
    assert.doesNotMatch(code("components/layout/FarajAIComingSoon.tsx"), /aiActions|app\/actions|askFarajAI|fetch\(|API_KEY|apiKey|configured|progress|%|20\d\d/);
    const modal = read("components/shared/Modal.tsx");
    assert.match(modal, /e\.key === "Escape"/); assert.match(modal, /closeRef\.current\?\.focus\(\)/); assert.match(modal, /aria-modal="true"/); assert.match(modal, /className="close" onClick=\{onClose\} aria-label="Close"/, "top-right X");
    const css = read("app/globals.css");
    assert.match(css, /\.fai-soon\{[^}]*animation:fadeInUp/); assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{\.fai-soon/); assert.match(css, /@media \(max-width:480px\)\{\.fai-soon-art/);
  });
  test("nothing on the AI backend changed: the chat panel, its actions, the provider layer and the configuration code are byte-identical to the last commit", () => {
    for (const f of ["components/layout/FarajAIPanel.tsx", "app/aiActions.ts", "lib/ai.ts", "lib/aiProvider.ts", "lib/aiContext.ts", "lib/aiAnalytics.ts", "lib/healthCheck.ts", "render.yaml", ".env.example"]) {
      const diff = execSync(`git diff --stat HEAD -- "${f}"`, { cwd: root }).toString().trim();
      assert.equal(diff, "", `${f} must be untouched`);
    }
    assert.match(read("lib/featureFlags.ts"), /To bring Faraj AI back, flip this to `true`/);
  });
});
