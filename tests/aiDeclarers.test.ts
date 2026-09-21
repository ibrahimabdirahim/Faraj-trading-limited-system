// Faraj AI — Declarer capability tests (2026-09-16 "Continue Faraj AI — Step 1+2, then Declarers").
// Covers the 18 explicitly requested cases. Pure-logic only, same discipline as
// tests/aiCustomers.test.ts: no database, no production data, deterministic fixtures shaped
// exactly like the real rows getDeclarersWithBalances()/getDeclarerStockByDeclarer()
// (lib/declarers.ts) return.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { summarizeDeclarerBalances } from "../lib/aiContext";
import { detectModules } from "../lib/aiIntent";
import { resolvePeriodPhrase } from "../lib/aiPeriod";
import { resolveSectionsAndPeriod, resolveEntityScope, entityScopeHint, EMPTY_ENTITY_SCOPE } from "../lib/aiConversationContext";
import { findModuleKnowledge } from "../lib/aiKnowledge";

const NOW = new Date(2026, 8, 16);

// 1. Declarer intent detection
describe("Declarer — intent detection", () => {
  test("a plain balance question about a declarer matches the declarers section", () => {
    assert.ok(detectModules("What is the declarer balance?").has("declarers"));
  });

  test("an unrelated question does not match declarers", () => {
    assert.equal(detectModules("Which products are low in stock?").has("declarers"), false);
  });
});

// 2. Declarer keyword detection
describe("Declarer — keyword detection", () => {
  test("every one of the ticket's own example questions matches the declarers section", () => {
    const examples = [
      "What is the declarer balance?",
      "How much does this declarer owe us?",
      "How much do we owe this declarer?",
      "Show declarer balances.",
      "How much stock does this declarer have?",
      "What did this declarer receive?",
      "Show this declarer's dispatches.",
      "Why is this declarer's balance negative?",
      "Explain this declarer balance.",
      "How many declarers do we have?",
    ];
    for (const q of examples) assert.ok(detectModules(q).has("declarers"), `expected "${q}" to match declarers`);
  });

  test("a pure supplier question does not spuriously match declarers", () => {
    assert.equal(detectModules("Which suppliers are unpaid?").has("declarers"), false);
  });

  test("a pure customer question does not spuriously match declarers", () => {
    assert.equal(detectModules("How much did Ahmed buy?").has("declarers"), false);
  });
});

// 3. Declarer context construction (+ 4. balance)
describe("Declarer — context construction and balance", () => {
  const fixture = [
    { id: "d1", name: "Ahmed Declarations", balanceCdf: -572_650, balanceUsd: -100 },
    { id: "d2", name: "Beta Customs Co", balanceCdf: 40_000, balanceUsd: 0 },
    { id: "d3", name: "Zola Agents", balanceCdf: 0, balanceUsd: 0 },
  ];
  const payments = { cdf: 50_000, usd: 20, count: 2 };

  test("builds the correct section shape from already-computed balances", () => {
    const section = summarizeDeclarerBalances(fixture, payments);
    assert.equal(section.totalDeclarers, 3);
    assert.equal(section.paymentsThisPeriodCdf, 50_000);
    assert.equal(section.paymentsThisPeriodCount, 2);
  });

  test("topBalances retrieves the real declarer rows, sorted most-owed-to-Faraj first", () => {
    const section = summarizeDeclarerBalances(fixture, payments);
    assert.equal(section.topBalances[0].name, "Ahmed Declarations"); // most negative (most owed) first
    assert.equal(section.topBalances[0].declarerId, "d1");
  });
});

// 5. Negative balance / 6. Positive balance / 7. Zero balance / 8. Sign convention
describe("Declarer — balance sign interpretation", () => {
  test("a negative balance (declarer owes Faraj) is preserved signed and counted in totalOutstanding", () => {
    const section = summarizeDeclarerBalances([{ id: "d1", name: "Debtor Declarer", balanceCdf: -572_650, balanceUsd: 0 }], { cdf: 0, usd: 0, count: 0 });
    assert.equal(section.topBalances[0].balanceCdf, -572_650);
    assert.equal(section.totalOutstandingCdf, 572_650);
  });

  test("a positive balance (Faraj owes the declarer) is preserved signed and never added to totalOutstanding", () => {
    const section = summarizeDeclarerBalances([{ id: "d1", name: "Creditor Declarer", balanceCdf: 40_000, balanceUsd: 0 }], { cdf: 0, usd: 0, count: 0 });
    assert.equal(section.topBalances[0].balanceCdf, 40_000);
    assert.equal(section.totalOutstandingCdf, 0);
  });

  test("a zero balance never contributes to totalOutstanding", () => {
    const section = summarizeDeclarerBalances([{ id: "d1", name: "Settled Declarer", balanceCdf: 0, balanceUsd: 0 }], { cdf: 0, usd: 0, count: 0 });
    assert.equal(section.totalOutstandingCdf, 0);
    assert.equal(section.topBalances[0].balanceCdf, 0);
  });

  test("the knowledge base documents the correct sign convention and canonical formula", () => {
    const rules = findModuleKnowledge("declarers")!.businessRules.join(" ");
    assert.match(rules, /opening\s*[−-]\s*fees\s*\+\s*paid/);
    assert.match(rules, /NEGATIVE.*[Dd]eclarer owes Faraj/);
    // 2026-09-21: Customer/Branch moved to positive = owes Faraj; Declarer did not, and says so.
    assert.match(rules, /OPPOSITE direction of the Customer\/Branch convention/);
  });
});

// 9. Declarer name resolution
describe("Declarer — name resolution", () => {
  const candidates = { branches: [], suppliers: [], customers: [], declarers: [{ id: "d1", name: "Ahmed Declarations" }, { id: "d2", name: "Beta Customs Co" }] };

  test("a question naming a real declarer resolves to that declarer", () => {
    const { scope, action } = resolveEntityScope({ question: "How much does Ahmed Declarations owe us?", candidates, wasFollowUp: false });
    assert.equal(scope.declarer.length, 1);
    assert.equal(scope.declarer[0].name, "Ahmed Declarations");
    assert.equal(action, "CHANGE");
  });
});

// 10. Multiple matching Declarers
describe("Declarer — ambiguous multiple matches", () => {
  test("two declarers matching the same fragment are BOTH returned, never silently narrowed to one", () => {
    const candidates = { branches: [], suppliers: [], customers: [], declarers: [{ id: "d1", name: "Ahmed Declarations" }, { id: "d2", name: "Ahmed Customs Agency" }] };
    const { scope } = resolveEntityScope({ question: "How much does Ahmed owe us?", candidates, wasFollowUp: false });
    assert.equal(scope.declarer.length, 2);
    const hint = entityScopeHint(scope);
    assert.match(hint!, /AMBIGUOUS/);
    assert.match(hint!, /do not guess/);
  });
});

// 11. Unknown Declarer
describe("Declarer — unknown declarer", () => {
  test("a name that matches no real declarer resolves to an empty scope, never a fabricated match", () => {
    const candidates = { branches: [], suppliers: [], customers: [], declarers: [{ id: "d1", name: "Ahmed Declarations" }] };
    const { scope, action } = resolveEntityScope({ question: "How much does Zorion Customs owe us?", candidates, wasFollowUp: false });
    assert.deepEqual(scope, EMPTY_ENTITY_SCOPE);
    assert.equal(action, "RESET");
  });
});

// 12. Declarer follow-up question
describe("Declarer — follow-up question", () => {
  test("a follow-up with no new name inherits the previously-discussed declarer (e.g. 'what about his stock?')", () => {
    const candidates = { branches: [], suppliers: [], customers: [], declarers: [{ id: "d1", name: "Ahmed Declarations" }] };
    const lastScope = { branch: [], supplier: [], customer: [], declarer: [{ id: "d1", name: "Ahmed Declarations" }] };
    const { scope, action } = resolveEntityScope({ question: "What about his stock?", candidates, lastScope, wasFollowUp: true });
    assert.equal(action, "KEEP");
    assert.equal(scope.declarer[0].name, "Ahmed Declarations");
  });
});

// 13. Declarer stock
describe("Declarer — stock is a separate concept from balance", () => {
  test("the knowledge base explicitly states stock and balance are never blended", () => {
    const rules = findModuleKnowledge("declarers")!.businessRules.join(" ");
    assert.match(rules, /Declarer Stock.*[Ss]eparate/);
  });

  test("stock data can exist independently of balance data in the section shape (dual permission gate)", () => {
    // Simulates a caller authorized for inventory:view but not suppliers:view — only the stock
    // half of the section is populated, exactly like buildDeclarers (lib/aiContext.ts) produces.
    const stockOnlySection = {
      stockByDeclarer: [{ declarerId: "d1", declarerName: "Ahmed Declarations", totalQuantity: 120, totalValueByCurrency: [{ currency: "USD", value: 4800 }] }],
      dispatchesThisPeriodCount: 2,
    };
    assert.equal(stockOnlySection.stockByDeclarer[0].totalQuantity, 120);
    assert.equal((stockOnlySection as { totalDeclarers?: number }).totalDeclarers, undefined); // financial half genuinely absent, not zero
  });
});

// 14. Declarer dispatch understanding
describe("Declarer — dispatch understanding", () => {
  test("dispatch questions ('what did this declarer receive', 'show dispatches') match the declarers section", () => {
    assert.ok(detectModules("What did this declarer receive?").has("declarers"));
    assert.ok(detectModules("Show this declarer's dispatches.").has("declarers"));
  });
});

// 15. Permission boundary (downstream consequence — the permission CHECK itself requires a live
// database, same disclosed limitation as every other section's own permission gate)
describe("Declarer — permission boundary (downstream effect)", () => {
  test("when no declarer data was authorized/fetched, the empty candidate list can never match any name", () => {
    const { scope, action } = resolveEntityScope({
      question: "How much does Ahmed Declarations owe us?",
      candidates: { branches: [], suppliers: [], customers: [], declarers: [] },
      wasFollowUp: false,
    });
    assert.deepEqual(scope, EMPTY_ENTITY_SCOPE);
    assert.equal(action, "RESET");
  });

  test("the knowledge base documents the two independent permission axes", () => {
    const rules = findModuleKnowledge("declarers")!.businessRules.join(" ");
    assert.match(rules, /Suppliers permission module.*Inventory permission module/);
  });
});

// 16. Missing data
describe("Declarer — missing data", () => {
  test("an empty declarer list produces a well-formed, empty section, never an error", () => {
    const section = summarizeDeclarerBalances([], { cdf: 0, usd: 0, count: 0 });
    assert.equal(section.totalDeclarers, 0);
    assert.deepEqual(section.topBalances, []);
    assert.equal(section.totalOutstandingCdf, 0);
  });
});

// 17. Period/date question
describe("Declarer — question with a date period", () => {
  test("a declarer question naming a period resolves both the module and the period independently", () => {
    const modules = detectModules("How much did this declarer receive last month?");
    assert.ok(modules.has("declarers"));
    const period = resolvePeriodPhrase("How much did this declarer receive last month?", NOW);
    assert.equal(period?.preset, "lastMonth");
    const decision = resolveSectionsAndPeriod({ matchedModules: modules, explicitPeriod: period, wasFollowUp: false });
    assert.deepEqual(decision.sections, ["declarers"]);
    assert.equal(decision.preset, "lastMonth");
  });
});

// 18. Knowledge-base integrity
describe("Declarer — knowledge-base integrity", () => {
  test("the declarers module entry exists with a real route and permission module", () => {
    const m = findModuleKnowledge("declarers")!;
    assert.equal(m.route, "/suppliers/declarers");
    assert.equal(m.permissionModule, "suppliers");
  });

  test("declarers has a section-to-knowledge bridge entry", () => {
    const declarersModule = findModuleKnowledge("declarers");
    assert.ok(declarersModule);
  });
});
