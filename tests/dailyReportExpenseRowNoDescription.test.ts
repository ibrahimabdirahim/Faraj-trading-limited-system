// "Remove Description field from Daily Report Expenses" (2026-09-23) — UI only.
//
// Step 4 of the ONE ReportWizard (Admin and Branch Manager alike) renders each expense line as
// Category · Amount · Currency · remove. The description input is gone; nothing else moved: the
// line state still carries `description: ""`, the submitted payload still has the same shape, and
// the server's normalizeBranchExpenseLines (untouched) still defaults a blank description to the
// category name. The report edit modal keeps its own description-bearing row for existing records.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { normalizeBranchExpenseLines } from "../lib/branchExpenses";

const read = (p: string) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const code = (src: string) => src.split("\n").filter((l) => !/^\s*(\/\/|\*|\{\/\*|\/\*)/.test(l)).join("\n");
const wizard = read("components/daily-reports/ReportWizard.tsx");
const step4 = wizard.slice(wizard.indexOf("{step === 3 && ("), wizard.indexOf("{step === 4 && ("));
const css = read("app/globals.css");

describe("Step 4 expense row", () => {
  test("renders Category · Amount · Currency · remove — no Description input, no empty column", () => {
    assert.doesNotMatch(code(step4), /Description \(optional\)|description: e\.target\.value/);
    assert.match(step4, /<div className="exp-line exp-line-nodesc" key=\{i\}>/);
    const row = step4.slice(step4.indexOf('<div className="exp-line exp-line-nodesc"'), step4.indexOf("</div>\n              ))}"));
    const controls = [...row.matchAll(/<(select|input|button) /g)].map((m) => m[1]);
    assert.deepEqual(controls, ["select", "input", "select", "button"], "category select → amount input → currency select → remove button");
    assert.ok(row.indexOf('className="cur-input"') < row.indexOf("<option>CDF</option>"), "currency immediately after the amount");
    assert.match(row, /className="rm-line"/);
    assert.match(step4, /Add another expense/);
    assert.match(step4, /\{ category: "Other", description: "", amount: "", currency: "CDF" \}/, "line state shape unchanged");
  });
  test("grid: four columns on desktop and on mobile — the amount takes the freed space; the edit modal's five-column .exp-line is untouched", () => {
    assert.match(css, /\.exp-line\{display:grid;grid-template-columns:120px 1fr 130px 80px 34px;/);
    assert.match(css, /\.exp-line-nodesc\{grid-template-columns:150px 1fr 90px 34px\}/);
    assert.match(css, /\.exp-line\{grid-template-columns:1fr 1fr 1fr 60px 30px\} \.exp-line-nodesc\{grid-template-columns:1fr 1fr 64px 30px\}/);
    assert.match(read("components/daily-reports/ReportRowActions.tsx"), /<div className="exp-line" key=\{i\}>/);
  });
  test("submission and server contract unchanged: the payload still carries description (blank), and normalizeBranchExpenseLines still defaults it to the category", () => {
    assert.match(wizard, /expenses: expenses\.filter\(\(e\) => parseNum\(e\.amount\) > 0\)\.map\(\(e\) => \(\{ category: e\.category, description: e\.description, amount: parseNum\(e\.amount\), currency: e\.currency \}\)\)/);
    const r = normalizeBranchExpenseLines([{ category: "Transport", description: "", amount: 500, currency: "CDF" }]);
    assert.ok(r.ok); assert.equal(r.lines.length, 1); assert.equal(r.lines[0].description, "Transport"); assert.equal(r.lines[0].amount, 500);
    assert.doesNotMatch(read("database/prisma/schema.prisma").slice(read("database/prisma/schema.prisma").indexOf("model BranchExpense {")), /^model BranchExpense \{[\s\S]*?\}$/m.source === "" ? /x/ : /description\s+String\?/, "schema column unchanged (still a required String)");
  });
});
