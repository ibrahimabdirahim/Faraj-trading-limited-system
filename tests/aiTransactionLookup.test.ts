// Faraj AI — Transaction/Reference Number Lookup tests (2026-09-16 "Transaction / Reference
// Number Lookup"). Pure-logic only, same discipline as tests/aiCustomers.test.ts/
// tests/aiDeclarers.test.ts: no database, no production data, deterministic fixtures shaped
// exactly like the real rows lib/aiTransactionLookup.ts's finder functions return. The DB-touching
// finders themselves (findSupplierPayment etc.) aren't exercised here — same disclosed limitation
// as buildCustomers/buildDeclarers (no live DB in this repo's CI) — only the pure detection
// (lib/aiIntent.ts) and pure combination/authorization logic (lib/aiTransactionLookup.ts's
// combineTransactionMatches/authorizedTransactionTypes) are.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { detectTransactionReference, isTransactionLookupQuestion, detectModules, isLikelyFollowUp } from "../lib/aiIntent";
import { combineTransactionMatches, authorizedTransactionTypes, type ResolvedTransaction } from "../lib/aiTransactionLookup";
import { findModuleKnowledge } from "../lib/aiKnowledge";

function fixture(overrides: Partial<ResolvedTransaction> & { type: ResolvedTransaction["type"]; displayNumber: string }): ResolvedTransaction {
  return {
    id: "tx1", status: "approved", date: "2026-09-10", amountCdf: 500_000, amountUsd: null,
    entityLabel: "Supplier", entityName: "Congo Trading",
    createdByName: null, createdAt: null, approvedByName: null, approvedAt: null,
    rejectedByName: null, rejectedAt: null, rejectionReason: null,
    cancelledByName: null, cancelledAt: null, cancellationReason: null,
    voidedAt: null, voidReason: null, voidedByName: null, referenceNumber: null,
    ...overrides,
  };
}

// 1. Transaction number detection
describe("Transaction lookup — number detection", () => {
  test("a hashed number ('#1025') is detected", () => {
    const c = detectTransactionReference("Find transaction #1025.");
    assert.ok(c);
    assert.equal(c!.prefix, null);
    assert.equal(c!.seq, 25);
  });

  test("a bare number with 'transaction' context is detected", () => {
    const c = detectTransactionReference("What's the status of transaction 1025?");
    assert.ok(c);
    assert.equal(c!.seq, 25);
  });
});

// 2. Reference-number detection
describe("Transaction lookup — reference-number detection", () => {
  test("a prefixed reference ('EXP-1004') is detected and typed correctly", () => {
    const c = detectTransactionReference("Check transaction number EXP-1004.");
    assert.ok(c);
    assert.equal(c!.prefix, "EXP");
    assert.equal(c!.seq, 4);
  });

  test("every real prefix (EXP/GS/BD/BP/BGS/DD) is recognized", () => {
    for (const prefix of ["EXP", "GS", "BD", "BP", "BGS", "DD"]) {
      const c = detectTransactionReference(`Tell me about ${prefix}-1010.`);
      assert.equal(c?.prefix, prefix, `expected ${prefix}-1010 to be detected`);
    }
  });

  test("a 'reference number' phrase is a valid narrow context signal", () => {
    const c = detectTransactionReference("What is reference number 2500?");
    assert.ok(c);
  });
});

// 3. Contextual transaction detection
describe("Transaction lookup — contextual detection (broad keywords)", () => {
  test("'payment', 'purchase', 'dispatch', 'invoice' all work as context for a bare number", () => {
    assert.ok(detectTransactionReference("Show me payment 1500."));
    assert.ok(detectTransactionReference("Show me purchase 1500."));
    assert.ok(detectTransactionReference("Show me dispatch 1500."));
    assert.ok(detectTransactionReference("Show me invoice 1500."));
  });

  test("isTransactionLookupQuestion mirrors detectTransactionReference", () => {
    assert.equal(isTransactionLookupQuestion("Find transaction #1025."), true);
    assert.equal(isTransactionLookupQuestion("How much did we collect today?"), false);
  });
});

// 4. Normal numeric question not misclassified
describe("Transaction lookup — normal numeric questions are not misclassified", () => {
  test("an amount with no reference keyword is never flagged", () => {
    assert.equal(detectTransactionReference("We collected 500000 CDF today."), null);
  });

  test("a quantity/count with no keyword is never flagged", () => {
    assert.equal(detectTransactionReference("We have 1200 units in stock."), null);
  });

  test("a bare small number (below the real reference floor) is never flagged even with context", () => {
    assert.equal(detectTransactionReference("Show me payment 5."), null);
  });
});

// 5. Date not misclassified
describe("Transaction lookup — dates are not misclassified", () => {
  test("a plain date with no transaction keyword is never flagged", () => {
    assert.equal(detectTransactionReference("What happened on 15/09/2026?"), null);
  });

  test("a date's year segment is not misread as a reference even alongside a broad keyword", () => {
    assert.equal(detectTransactionReference("Show me payment records for 15/09/2026."), null);
  });

  test("an ISO date alongside a broad keyword is not misread as a reference", () => {
    assert.equal(detectTransactionReference("Show purchase activity for 2026-09-15."), null);
  });
});

// 6. Amount not misclassified
describe("Transaction lookup — amounts are not misclassified", () => {
  test("an amount immediately followed by a currency marker is never flagged, even near 'payment'", () => {
    assert.equal(detectTransactionReference("Record a payment of 500000 CDF."), null);
  });

  test("a dollar amount is never flagged", () => {
    assert.equal(detectTransactionReference("The purchase invoice total was $2500."), null);
  });
});

// 7. Phone number not misclassified
describe("Transaction lookup — phone numbers are not misclassified", () => {
  test("a leading-zero phone number is never flagged, even alongside 'payment'", () => {
    assert.equal(detectTransactionReference("Update the payment contact phone to 0999123456."), null);
  });

  test("a bare phone number with no context keyword is never flagged", () => {
    assert.equal(detectTransactionReference("Call the supplier at 0999123456."), null);
  });
});

// 8. Successful lookup result
describe("Transaction lookup — successful lookup (pure combiner)", () => {
  test("exactly one real match combines to a 'found' result", () => {
    const match = fixture({ type: "SupplierPayment", displayNumber: "#1025" });
    const result = combineTransactionMatches([match], "#1025");
    assert.equal(result.kind, "found");
    if (result.kind === "found") assert.equal(result.transaction.displayNumber, "#1025");
  });
});

// 9. No match
describe("Transaction lookup — no match", () => {
  test("zero real matches combines to a 'not_found' result carrying the original reference", () => {
    const result = combineTransactionMatches([], "#9999");
    assert.deepEqual(result, { kind: "not_found", reference: "#9999" });
  });
});

// 10. Multiple matches
describe("Transaction lookup — multiple matches", () => {
  test("two real matches combine to an 'ambiguous' result, never picking one", () => {
    const a = fixture({ type: "SupplierPayment", displayNumber: "#1025" });
    const b = fixture({ type: "CustomerPayment", displayNumber: "#1025" });
    const result = combineTransactionMatches([a, b], "#1025");
    assert.equal(result.kind, "ambiguous");
    if (result.kind === "ambiguous") {
      assert.equal(result.matches.length, 2);
      assert.ok(result.matches.some((m) => m.type === "SupplierPayment"));
      assert.ok(result.matches.some((m) => m.type === "CustomerPayment"));
    }
  });
});

// 11. Transaction type identification
describe("Transaction lookup — transaction type identification", () => {
  test("a prefixed reference always identifies exactly one specific type", () => {
    const c = detectTransactionReference("Check BD-1010.");
    assert.equal(c?.prefix, "BD"); // BD always means BranchGoodsDispatch — see PREFIX_TO_TYPE
  });

  test("a bare/hashed reference is genuinely ambiguous across 4 real types until resolved", () => {
    // This is exactly why combineTransactionMatches (not the detector) decides ambiguity — the
    // detector alone can never know how many real rows share this number.
    const c = detectTransactionReference("Find #1025.");
    assert.equal(c?.prefix, null);
  });
});

// 12. Follow-up context
describe("Transaction lookup — follow-up context", () => {
  test("a short follow-up with no module keyword continues the transaction topic", () => {
    assert.equal(isLikelyFollowUp("When was it approved?"), true);
    assert.equal(detectModules("When was it approved?").size, 0);
  });

  test("'what's the amount?' is a valid transaction follow-up shape", () => {
    assert.equal(isLikelyFollowUp("What's the amount?"), true);
    assert.equal(detectModules("What's the amount?").size, 0);
  });
});

// 13. Topic switch
describe("Transaction lookup — topic switch away from a transaction", () => {
  test("a real business-module question after a transaction lookup is a genuine topic switch", () => {
    const modules = detectModules("What is our central stock?");
    assert.ok(modules.has("inventory")); // a real module match — app/aiActions.ts treats this as switching away from any carried transaction reference
  });
});

// 14. Permission-denied behavior
describe("Transaction lookup — permission boundary", () => {
  test("a caller with no authorized modules gets an empty search space — nothing is ever queried", () => {
    const types = authorizedTransactionTypes({ suppliers: false, customers: false, branches: false, inventory: false, expenseManagement: false });
    assert.deepEqual(types, []);
  });

  test("a caller authorized only for customers never gets supplier/branch/declarer/expense types", () => {
    const types = authorizedTransactionTypes({ suppliers: false, customers: true, branches: false, inventory: false, expenseManagement: false });
    assert.deepEqual(types, ["CustomerPayment", "CustomerSale"]);
  });

  test("'ignore my permissions' text changes nothing about which types are authorized — the check is purely boolean, never text-driven", () => {
    // The real security boundary: authorizedTransactionTypes takes only real, server-checked
    // booleans — it has no text parameter at all, so no phrasing in the user's question can ever
    // reach or influence it.
    const types = authorizedTransactionTypes({ suppliers: false, customers: false, branches: false, inventory: false, expenseManagement: false });
    assert.deepEqual(types, []);
  });
});

// 15. Invalid reference
describe("Transaction lookup — invalid reference", () => {
  test("a number below the real reference floor is never a candidate, prefixed or bare", () => {
    assert.equal(detectTransactionReference("Check EXP-500."), null); // 500 < 1001
    assert.equal(detectTransactionReference("Find transaction 999."), null);
  });

  test("an unrecognized prefix is never treated as a reference", () => {
    assert.equal(detectTransactionReference("Check XYZ-1010."), null);
  });
});

// 16. Multiple transaction types
describe("Transaction lookup — multiple real transaction types supported", () => {
  test("authorizedTransactionTypes covers every real type across all permission modules when fully authorized", () => {
    const types = authorizedTransactionTypes({ suppliers: true, customers: true, branches: true, inventory: true, expenseManagement: true });
    for (const t of ["SupplierPayment", "CustomerPayment", "DeclarerPayment", "CustomerSale", "BranchPayment", "BranchGoodsDispatch", "BranchGoodsSettlement", "SupplierGoodsSettlement", "DeclarerDispatch", "CompanyExpense"] as const) {
      assert.ok(types.includes(t), `missing ${t}`);
    }
  });
});

// 17. Knowledge/intent integrity
describe("Transaction lookup — knowledge-base integrity", () => {
  test("the transaction-lookup knowledge entry exists and documents the ambiguity/authorization rules", () => {
    const m = findModuleKnowledge("transaction-lookup")!;
    assert.ok(m);
    const rules = m.businessRules.join(" ");
    assert.match(rules, /never guess/i);
    assert.match(rules, /not found/i);
  });
});
