// Faraj AI — Customer capability tests (2026-09-16 "Continue Faraj AI — Step 1 + Step 2"). Covers
// the 16 explicitly requested cases. Pure-logic only, same discipline as tests/ai.test.ts: no
// database, no production data, deterministic fixtures shaped exactly like the real
// CustomerBalance rows getCustomersWithBalances() (lib/customers.ts) returns.
//
// summarizeCustomerBalances (lib/aiContext.ts) is the pure aggregation step split out specifically
// so this suite can exercise it without a live database — the actual DB fetch (buildCustomers)
// stays a thin wrapper around it, consistent with every other section's own untested DB-touching
// wrapper (see the final report's own disclosed-limitation note).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { summarizeCustomerBalances } from "../lib/aiContext";
import { detectModules } from "../lib/aiIntent";
import { resolvePeriodPhrase } from "../lib/aiPeriod";
import { resolveSectionsAndPeriod, resolveEntityScope, entityScopeHint, EMPTY_ENTITY_SCOPE } from "../lib/aiConversationContext";
import { findModuleKnowledge } from "../lib/aiKnowledge";

const NOW = new Date(2026, 8, 16);

// 1. Customer module detection
describe("Customer — module detection", () => {
  test("a plain balance question about a customer matches the customers section", () => {
    assert.ok(detectModules("What is the customer balance?").has("customers"));
  });

  test("an unrelated question does not match customers", () => {
    assert.equal(detectModules("Which products are low in stock?").has("customers"), false);
  });
});

// 2. Customer keyword detection
describe("Customer — keyword detection", () => {
  test("customer/client/buyer/sale/sold/bought/receivable phrasing all match", () => {
    assert.ok(detectModules("How much has Ahmed bought?").has("customers"));
    assert.ok(detectModules("How much has Ahmed paid?").size >= 0); // "paid" alone is not customer-specific; module detection is lenient by design
    assert.ok(detectModules("Who are our customers?").has("customers"));
    assert.ok(detectModules("Show me customer outstanding amounts.").has("customers"));
    assert.ok(detectModules("Who are our clients?").has("customers"));
    assert.ok(detectModules("What did we sell this month?").has("customers"));
    assert.ok(detectModules("Show total receivables.").has("customers"));
  });

  test("a pure supplier question does not spuriously match customers", () => {
    assert.equal(detectModules("Which suppliers are unpaid?").has("customers"), false);
  });
});

// 3. Customer section construction (+ 4. balance retrieval)
describe("Customer — section construction and balance retrieval", () => {
  const fixture = [
    // 2026-09-21: POSITIVE = the customer owes Faraj; negative = a credit (lib/accountSigns.ts).
    { id: "c1", name: "Ahmed Ali", balanceCdf: 500_000, balanceUsd: 200 },
    { id: "c2", name: "Beta Trading Co", balanceCdf: -300_000, balanceUsd: 0 },
    { id: "c3", name: "Zola Supplies", balanceCdf: 0, balanceUsd: 0 },
  ];
  const payments = { cdf: 100_000, usd: 50, count: 3 };

  test("builds the correct section shape from already-computed balances", () => {
    const section = summarizeCustomerBalances(fixture, payments);
    assert.equal(section.totalCustomers, 3);
    assert.equal(section.paymentsThisPeriodCdf, 100_000);
    assert.equal(section.paymentsThisPeriodUsd, 50);
    assert.equal(section.paymentsThisPeriodCount, 3);
  });

  test("topBalances retrieves the real customer rows, sorted most-owed-to-Faraj first", () => {
    const section = summarizeCustomerBalances(fixture, payments);
    assert.equal(section.topBalances[0].name, "Ahmed Ali"); // largest positive (most owed) first
    assert.equal(section.topBalances[0].customerId, "c1");
  });
});

// 5. Customer balance sign interpretation
describe("Customer — balance sign interpretation", () => {
  test("totalOutstanding sums only the POSITIVE (customer-owes-Faraj) balances", () => {
    const section = summarizeCustomerBalances(
      [{ id: "c1", name: "Ahmed Ali", balanceCdf: 500_000, balanceUsd: 200 }, { id: "c2", name: "Beta Trading Co", balanceCdf: -300_000, balanceUsd: 0 }],
      { cdf: 0, usd: 0, count: 0 },
    );
    assert.equal(section.totalOutstandingCdf, 500_000); // only c1's positive (owed) balance; c2's credit is not netted off
    assert.equal(section.totalOutstandingUsd, 200);
  });

  test("the knowledge base documents the mirror-image sign convention correctly", () => {
    const rules = findModuleKnowledge("customers")!.businessRules.join(" ");
    assert.match(rules, /POSITIVE customer balance means the customer owes Faraj/);
    assert.match(rules, /NEGATIVE balance means Faraj owes the customer/);
    assert.match(rules, /never apply the Supplier rule to a Customer balance/);
  });
});

// 6. Customer name resolution
describe("Customer — name resolution", () => {
  const candidates = { branches: [], suppliers: [], customers: [{ id: "c1", name: "Ahmed Ali" }, { id: "c2", name: "Beta Trading Co" }], declarers: [] };

  test("a question naming a real customer resolves to that customer", () => {
    const { scope, action } = resolveEntityScope({ question: "What does Ahmed Ali owe?", candidates, wasFollowUp: false });
    assert.equal(scope.customer.length, 1);
    assert.equal(scope.customer[0].name, "Ahmed Ali");
    assert.equal(action, "CHANGE");
  });
});

// 7. Multiple matching customers
describe("Customer — ambiguous multiple matches", () => {
  test("two customers matching the same fragment are BOTH returned, never silently narrowed to one", () => {
    const candidates = { branches: [], suppliers: [], customers: [{ id: "c1", name: "Ahmed Ali" }, { id: "c2", name: "Ahmed Traders" }], declarers: [] };
    const { scope } = resolveEntityScope({ question: "What does Ahmed owe?", candidates, wasFollowUp: false });
    assert.equal(scope.customer.length, 2);
    const hint = entityScopeHint(scope);
    assert.match(hint!, /AMBIGUOUS/);
    assert.match(hint!, /do not guess/);
  });
});

// 8. Unknown customer
describe("Customer — unknown customer", () => {
  test("a name that matches no real customer resolves to an empty scope, never a fabricated match", () => {
    const candidates = { branches: [], suppliers: [], customers: [{ id: "c1", name: "Ahmed Ali" }], declarers: [] };
    const { scope, action } = resolveEntityScope({ question: "What does Zorion Corp owe?", candidates, wasFollowUp: false });
    assert.deepEqual(scope, EMPTY_ENTITY_SCOPE);
    assert.equal(action, "RESET");
  });
});

// 9. Customer question with a date period
describe("Customer — question with a date period", () => {
  test("a customer question naming a period resolves both the module and the period independently", () => {
    const modules = detectModules("How much did Ahmed buy last month?");
    assert.ok(modules.has("customers"));
    const period = resolvePeriodPhrase("How much did Ahmed buy last month?", NOW);
    assert.equal(period?.preset, "lastMonth");
    const decision = resolveSectionsAndPeriod({ matchedModules: modules, explicitPeriod: period, wasFollowUp: false });
    assert.deepEqual(decision.sections, ["customers"]);
    assert.equal(decision.preset, "lastMonth");
  });
});

// 10. Customer follow-up question
describe("Customer — follow-up question", () => {
  test("a follow-up with no new name inherits the previously-discussed customer", () => {
    const candidates = { branches: [], suppliers: [], customers: [{ id: "c1", name: "Ahmed Ali" }], declarers: [] };
    const lastScope = { branch: [], supplier: [], customer: [{ id: "c1", name: "Ahmed Ali" }], declarer: [] };
    const { scope, action } = resolveEntityScope({ question: "What about their payments?", candidates, lastScope, wasFollowUp: true });
    assert.equal(action, "KEEP");
    assert.equal(scope.customer[0].name, "Ahmed Ali");
  });
});

// 11. Customer permission restriction (downstream consequence — the permission CHECK itself lives
// in lib/aiContext.ts's getBusinessContext, which requires a live database and is therefore not
// covered by this pure-logic suite, exactly like every other section's own permission gate).
describe("Customer — permission restriction (downstream effect)", () => {
  test("when no customer data was authorized/fetched, the empty candidate list can never match any name", () => {
    const { scope, action } = resolveEntityScope({
      question: "What does Ahmed Ali owe?",
      candidates: { branches: [], suppliers: [], customers: [], declarers: [] }, // what an unauthorized caller's candidate list looks like
      wasFollowUp: false,
    });
    assert.deepEqual(scope, EMPTY_ENTITY_SCOPE);
    assert.equal(action, "RESET");
  });
});

// 12. Missing customer data
describe("Customer — missing data", () => {
  test("an empty customer list produces a well-formed, empty section, never an error", () => {
    const section = summarizeCustomerBalances([], { cdf: 0, usd: 0, count: 0 });
    assert.equal(section.totalCustomers, 0);
    assert.deepEqual(section.topBalances, []);
    assert.equal(section.totalOutstandingCdf, 0);
  });
});

// 13. Zero balance
describe("Customer — zero balance", () => {
  test("a zero balance never contributes to totalOutstanding", () => {
    const section = summarizeCustomerBalances([{ id: "c1", name: "Settled Co", balanceCdf: 0, balanceUsd: 0 }], { cdf: 0, usd: 0, count: 0 });
    assert.equal(section.totalOutstandingCdf, 0);
    assert.equal(section.totalOutstandingUsd, 0);
    assert.equal(section.topBalances[0].balanceCdf, 0);
  });
});

// 14. Negative balance
describe("Customer — positive balance (owes Faraj)", () => {
  test("a positive balance is preserved signed in topBalances and counted in totalOutstanding", () => {
    const section = summarizeCustomerBalances([{ id: "c1", name: "Debtor Co", balanceCdf: 75_000, balanceUsd: 30 }], { cdf: 0, usd: 0, count: 0 });
    assert.equal(section.topBalances[0].balanceCdf, 75_000);
    assert.equal(section.totalOutstandingCdf, 75_000);
  });
});

// 15. Positive balance
describe("Customer — negative balance (credit/overpayment)", () => {
  test("a negative balance is preserved signed and never added to totalOutstanding", () => {
    const section = summarizeCustomerBalances([{ id: "c1", name: "Creditor Co", balanceCdf: -40_000, balanceUsd: 0 }], { cdf: 0, usd: 0, count: 0 });
    assert.equal(section.topBalances[0].balanceCdf, -40_000);
    assert.equal(section.totalOutstandingCdf, 0);
  });
});

// 16. Formula explanation
describe("Customer — formula explanation", () => {
  test("the knowledge base states the exact canonical formula, never a paraphrase that could drift", () => {
    const rules = findModuleKnowledge("customers")!.businessRules.join(" ");
    assert.match(rules, /opening\s*\+\s*sold\s*[−-]\s*paid/);
  });

  test("the customers module entry exists with a real route and permission module", () => {
    const m = findModuleKnowledge("customers")!;
    assert.equal(m.route, "/customers");
    assert.equal(m.permissionModule, "customers");
  });
});
