// Locked issued documents (SavedStatement, GeneratedReport) are never rewritten by the balance-
// convention change. A document issued BEFORE it is only CLASSIFIED (from its own kind/slug and
// generatedAt) so the viewer can show a historical notice instead of today's "owes" captions.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { BALANCE_CONVENTION_CHANGED_AT, isPreviousConventionStatement, isPreviousConventionReport, PREVIOUS_CONVENTION_NOTICE } from "../lib/balanceConvention";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const before = new Date(BALANCE_CONVENTION_CHANGED_AT.getTime() - 1), onOrAfter = BALANCE_CONVENTION_CHANGED_AT;

describe("classification", () => {
  test("Branch/Customer statements issued before the change are 'previous convention'; Supplier/Declarer never are; nothing issued after is", () => {
    assert.equal(isPreviousConventionStatement("branch", before), true);
    assert.equal(isPreviousConventionStatement("customer", before), true);
    assert.equal(isPreviousConventionStatement("supplier", before), false, "the Supplier convention did not change");
    assert.equal(isPreviousConventionStatement("declarer", before), false);
    assert.equal(isPreviousConventionStatement("branch", onOrAfter), false);
  });

  test("only reports that contain a Branch/Customer balance are flagged", () => {
    for (const slug of ["branch-settlement", "customer-balance", "general"]) assert.equal(isPreviousConventionReport(slug, before), true, slug);
    for (const slug of ["outstanding-balance", "purchase", "cash", "inventory", "payment"]) assert.equal(isPreviousConventionReport(slug, before), false, slug);
    assert.equal(isPreviousConventionReport("branch-settlement", onOrAfter), false);
    assert.match(PREVIOUS_CONVENTION_NOTICE, /exactly as issued/);
  });
});

describe("the documents themselves are never modified", () => {
  test("no code path updates a SavedStatement or GeneratedReport snapshot; the classifier is pure", () => {
    const walk = (dir: string, out: string[] = []) => { for (const e of fs.readdirSync(path.join(__dirname, "..", dir), { withFileTypes: true })) { const rel = `${dir}/${e.name}`; if (e.isDirectory()) walk(rel, out); else if (/\.(ts|tsx)$/.test(e.name)) out.push(rel); } return out; };
    for (const f of [...walk("lib"), ...walk("app"), ...walk("scripts"), ...walk("components")]) {
      // The only permitted write after creation is the soft delete (deletedAt / deletedById / reason).
      const src = read(f);
      for (const m of src.matchAll(/(savedStatement|generatedReport)\.(update|updateMany|upsert)\(/g)) {
        const call = src.slice(m.index!, m.index! + 400);
        assert.doesNotMatch(call.slice(0, call.indexOf(");") + 2), /snapshot|filters\s*:|documentNo\s*:/, `${f} must never rewrite a locked document's contents`);
      }
    }
    const mod = read("lib/balanceConvention.ts").replace(/^\s*\/\/.*$/gm, "");
    assert.doesNotMatch(mod, /prisma|server-only|import /, "pure classification: no database access at all");
  });

  test("the saved-statement viewer shows the notice and suppresses today's captions; a LIVE statement is never flagged", () => {
    const page = read("app/(app)/reports/statement-history/[id]/page.tsx");
    assert.match(page, /previousConvention=\{isPreviousConventionStatement\(saved\.kind, saved\.generatedAt\)\}/);
    const ledger = read("components/reports/StatementLedger.tsx");
    assert.equal(ledger.split('caption: previousConvention ? "As issued (previous convention)" : outstandingCaption(kind, statement.closingBalance)').length - 1, 4);
    assert.match(ledger, /previousConvention \? PREVIOUS_CONVENTION_NOTICE :/);
    for (const f of ["components/reports/StatementWorkspace.tsx"]) assert.doesNotMatch(read(f), /previousConvention/, "the live generator never sets it");
    assert.match(read("app/(app)/reports/history/[id]/page.tsx"), /isPreviousConventionReport\(slug, historical\.generatedAt\)/);
  });
});
