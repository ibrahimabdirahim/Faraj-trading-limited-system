// Faraj AI — system knowledge base (Phase 1 + Phase 11 of the Knowledge & Learning System).
//
// Pure data, no "server-only", no Prisma import — safe to read from anywhere, and the seam a
// future DB-backed knowledge source (policies/FAQs/procedures, per Phase 11) would plug into
// without any call site changing: `findModuleKnowledge`/`searchModuleKnowledge` are the only
// two functions callers use, so a future version could merge in DB rows behind the same two
// function signatures.
//
// Every route/action/business-rule below was confirmed against the real page files — never
// invent a button, page, or field here. If the UI changes, update the entry that describes it.
import type { Module } from "./permissionTypes";
import type { SectionKey } from "./aiContext";

export type ModuleKnowledge = {
  key: string;
  name: string;
  route: string | null;
  permissionModule: Module | null; // null = gated by a hard rule (e.g. admin-tier), not the permission matrix
  aliases: string[]; // keyword hints used by intent/module detection — lowercase, no punctuation
  purpose: string;
  commonQuestions: string[];
  actions: string[];
  businessRules: string[];
  // Other MODULE_KNOWLEDGE `key`s this module is commonly discussed alongside — the mechanism
  // behind "Faraj AI Knowledge Map": lets a system-help answer proactively point sideways
  // ("See also: X, Y") instead of only ever answering the single module literally named.
  relatedModules: string[];
};

export const MODULE_KNOWLEDGE: ModuleKnowledge[] = [
  {
    key: "dashboard", name: "Dashboard", route: "/", permissionModule: "dashboard",
    aliases: ["dashboard", "overview", "home"],
    purpose: "A company-wide, read-only overview: KPI summary, a filtered date-range section, low-stock alerts, a recent-activity feed, and a Tasks panel.",
    commonQuestions: ["What's my business overview?", "How is the company doing today?"],
    actions: ["View KPI summary", "Filter by date range", "View low-stock alerts", "View recent activity feed", "View Tasks panel"],
    businessRules: ["Read-only aggregator — every figure reuses the same canonical calculation shown on its own module (Finance, Branches, Inventory)", "The Monthly Profit section is only visible to Super Admin/General Admin"],
    relatedModules: ["branches", "finance", "tasks", "inventory"],
  },
  {
    key: "branches", name: "Branches", route: "/branches", permissionModule: "branches",
    aliases: ["branch", "branches", "location", "compare branches"],
    purpose: "Tracks each branch's activity, opening balances, and valuations, and lets you compare branches.",
    commonQuestions: ["Which branch is performing best?", "Compare today's branch collections", "What's Branch X's balance?"],
    actions: ["New Valuation", "New Report", "View Branch Accounts (dispatched/paid/balance per branch)", "Set Opening Balance (on Branch Accounts)"],
    businessRules: ["Only branches the current user is authorized to access are ever shown", "Keep CDF and USD separate", "Creating/editing the branch RECORD itself (name, manager, color, type) happens on Settings, not here"],
    relatedModules: ["daily-reports", "monthly-branch-profit", "finance"],
  },
  {
    key: "branch-cash-collection", name: "Branch Cash Collection", route: "/branches/accounts", permissionModule: "branches",
    aliases: ["cash collection", "collected", "collection", "branch cash"],
    purpose: "Tracks and compares cash collected and dispatched by each authorized branch.",
    commonQuestions: ["Which branch collected the most today?", "How much did Branch X collect?", "Which branch is underperforming?", "Compare today's branch collections."],
    actions: ["View dispatched/paid/balance per branch", "Set Opening Balance"],
    businessRules: ["Always use the canonical existing calculation — never invent a financial number", "Keep CDF and USD separate", "Only use branches the current user is authorized to access"],
    relatedModules: ["branches", "finance", "monthly-branch-profit"],
  },
  {
    key: "finance", name: "Finance and Cash Management", route: "/finance", permissionModule: "finance",
    aliases: ["finance", "cash", "available cash", "revenue"],
    purpose: "Company-wide cash position: collected cash, available cash, and currency conversion entries.",
    commonQuestions: ["How much cash did we collect today?", "What's our available cash?", "How much cash do we have in USD vs CDF?"],
    actions: ["Add Converted USD", "Set/Edit Opening Balance (admin-tier only)", "Export"],
    businessRules: ["CDF and USD are two separate currencies with no fixed exchange rate — never combined or converted", "Changing the Opening Cash Balance is admin-tier only, a hard rule independent of the permission matrix"],
    relatedModules: ["branches", "expenses", "suppliers"],
  },
  {
    key: "customers", name: "Customers", route: "/customers", permissionModule: "customers",
    aliases: ["customer", "customers", "client", "clients", "buyer", "sale", "sales", "receivable"],
    purpose: "Manage customers — buyers of Faraj's products/services — and their sales, payments, and outstanding balances. A completely separate financial party from Suppliers (Faraj buys FROM a supplier; a customer buys FROM Faraj).",
    commonQuestions: ["What is this customer's balance?", "How much does a customer owe?", "How much has a customer paid?", "How much has a customer bought?", "Who are our customers?", "Show customer outstanding amounts."],
    actions: ["Add Customer", "Record Sale", "Record Payment", "Edit/Delete/Export"],
    businessRules: [
      "Canonical formula: opening + sold − paid (see lib/customers.ts's foldCustomerBalance; signs from lib/accountSigns.ts)",
      "A POSITIVE customer balance means the customer owes Faraj (a receivable) — the ordinary state after a sale, never an error; a NEGATIVE balance means Faraj owes the customer (a credit/overpayment). Branch balances use the same direction. The Supplier convention is its own (there, negative means Faraj owes the supplier) — never apply the Supplier rule to a Customer balance or vice versa",
      "Keep CDF and USD separate — no fixed exchange rate, never blended",
    ],
    relatedModules: ["finance"],
  },
  {
    key: "declarers", name: "Declarers", route: "/suppliers/declarers", permissionModule: "suppliers",
    aliases: ["declarer", "declarers", "declaration", "declarations", "customs agent"],
    purpose: "Manage declarers — customs/import declaration agents — and their declaration fees, payments, outstanding balances, Declarer Stock, and Declarer Dispatch. A completely separate financial party from Supplier/Customer/Branch, and Declarer Stock is a completely separate concept from the Declarer financial balance.",
    commonQuestions: ["What is the declarer balance?", "How much does this declarer owe us?", "How much do we owe this declarer?", "Show declarer balances.", "How much stock does this declarer have?", "What did this declarer receive?", "Show this declarer's dispatches.", "How many declarers do we have?"],
    actions: ["Add Declarer", "Record Declarer Payment", "Create Declarer Dispatch (moves goods from Declarer Stock into Central Stock)", "Edit/Delete/Export"],
    businessRules: [
      "Canonical formula: opening − fees + paid (see lib/declarers.ts's foldDeclarerBalance)",
      "A NEGATIVE declarer balance means the Declarer owes Faraj (the ordinary state after a declaration fee accrues) — NOTE: the OPPOSITE direction of the Customer/Branch convention (there, POSITIVE = they owe Faraj), the OPPOSITE direction of the Supplier convention (there, negative means FARAJ owes the supplier). A POSITIVE declarer balance means Faraj owes the Declarer",
      "Declarer Stock (physical goods purchased through a declarer, not yet dispatched) is a SEPARATE figure from the Declarer's financial balance — never blend the two into one number",
      "Declarer financial actions (payments) require the Suppliers permission module; Declarer Stock/Dispatch require the Inventory permission module — a user can be authorized for one without the other",
      "Keep CDF and USD separate — no fixed exchange rate, never blended",
    ],
    relatedModules: ["suppliers", "inventory"],
  },
  {
    key: "suppliers", name: "Suppliers", route: "/suppliers", permissionModule: "suppliers",
    aliases: ["supplier", "suppliers", "purchase", "goods received", "goods settlement"],
    purpose: "Manage suppliers and their purchases, goods received, and goods settlements.",
    commonQuestions: ["Do we have any supplier overpayments?", "Which suppliers are unpaid?", "What's our total outstanding to suppliers?"],
    actions: ["Add Supplier", "Record Purchase", "Record Goods Settlement", "Record Goods Received", "Edit/Delete/Export"],
    businessRules: ["A negative supplier balance means Faraj owes the supplier (Namdai) — the ordinary state after a purchase, never hidden or shown as an error; a POSITIVE balance means the supplier owes Faraj (Anandai), a real overpayment/credit", "Keep CDF and USD separate"],
    relatedModules: ["finance", "expenses", "products"],
  },
  {
    key: "supplier-payments", name: "Supplier Payments", route: "/suppliers/payments", permissionModule: "suppliers",
    aliases: ["supplier payment", "pay supplier", "payment pending"],
    purpose: "Record and track payments made to suppliers.",
    commonQuestions: ["How much have we paid supplier X?", "Do we have supplier payments pending?"],
    actions: ["Pay Supplier", "Approve/Edit/Delete payment", "Export"],
    businessRules: ["A payment ADDS to the outstanding balance (moving it toward/through zero, regardless of its current sign — see foldOpeningBalance's own sign convention: negative = Faraj owes the supplier, positive = the supplier owes Faraj); overpaying past zero produces a POSITIVE (credit) balance, reported as-is, never as an absolute value"],
    relatedModules: ["suppliers", "finance"],
  },
  {
    key: "inventory", name: "Inventory", route: "/inventory", permissionModule: "inventory",
    aliases: ["inventory", "stock", "low stock"],
    purpose: "Warehouse and branch stock levels, stock adjustments, and low-stock alerts.",
    commonQuestions: ["Which products are low in stock?", "What's our warehouse stock total?"],
    actions: ["Adjust Stock", "Add Product", "View Warehouse Stock table", "View Branch Stock table"],
    businessRules: ["Stock counts are canonical — never estimated", "Branch selling prices are a separate permission (branch-pricing), not implied by inventory access"],
    relatedModules: ["products", "branch-pricing"],
  },
  {
    // Renamed 2026-09-20 "Standardize Head Office Warehouse Display Name" — the display-facing
    // name is "Central Stock" everywhere in Faraj OS now (see warehouseDisplayName in
    // lib/format.ts); "warehouse"/"Head Office" aliases are kept so an older phrasing still
    // resolves to this same entry, never a second/duplicate one.
    key: "warehouse-stock", name: "Central Stock", route: "/inventory", permissionModule: "inventory",
    aliases: ["warehouse", "warehouse stock", "central stock"],
    purpose: "The company's central stock total — a section of the Inventory page, not a separate page.",
    commonQuestions: ["How much stock do we have in Central Stock?", "What is the value of Central Stock?"],
    actions: ["View Central Stock table", "Adjust Stock"],
    businessRules: ["Same canonical stock figures as Inventory — never a separately computed total"],
    relatedModules: ["inventory"],
  },
  {
    key: "daily-reports", name: "Daily Reports", route: "/reports-daily", permissionModule: "daily-reports",
    aliases: ["daily report", "report submission", "missing report"],
    purpose: "Each branch's daily activity report — receipts, sales, and reconciliation for the day.",
    commonQuestions: ["Which branches haven't submitted today's report?", "What's the status of today's daily report?"],
    actions: ["Create/Edit/Delete report", "Approve report", "Export", "View Trash"],
    businessRules: ["A report only counts toward branch performance once it's approved"],
    relatedModules: ["branches", "finance"],
  },
  {
    key: "expenses", name: "Expenses", route: "/finance/expenses", permissionModule: "expense-management",
    aliases: ["expense", "expenses", "spending", "cost"],
    purpose: "Company and branch expenses, broken down by category.",
    commonQuestions: ["What were our expenses today?", "What's our biggest expense category?"],
    actions: ["New Expense", "Manage Categories", "Edit/Approve/Delete/Export"],
    businessRules: ["Expenses are broken down by category and kept separate by currency"],
    relatedModules: ["finance", "branches"],
  },
  {
    key: "tasks", name: "Tasks", route: "/tasks-goals/tasks", permissionModule: "tasks",
    aliases: ["task", "tasks", "assigned", "overdue", "to do", "attention"],
    purpose: "The operational command center: create, assign, and track day-to-day work across 11 categories (Reports, Finance, Suppliers, Inventory, Branches, Distribution, Staff, Operations, Business Goals, General, Custom Reminder). Separate from Business Goals, which is long-term strategy, not day-to-day work.",
    commonQuestions: ["What tasks are overdue?", "What do I need to do today?", "Do I have supplier follow-ups?", "How do I create a task?", "What tasks are connected to a goal?"],
    actions: ["Create Task (2-step: pick a category, then fill in its details)", "Create Reminder (a lighter version — just a title, date/time, repeat, and an optional related item)", "Edit/Delete Task", "Reassign", "Add a comment/progress update", "Mark Complete (with an optional completion note)", "Cancel/Reopen", "Quick-complete checkbox directly in the list"],
    businessRules: [
      "A task is overdue only once its due date has passed and it isn't completed/cancelled — a task due today is not yet overdue",
      "A task can optionally link to a Business Goal (Related Business Goal) — this is purely organizational; completing a task never automatically changes a goal's progress or status",
      "A regular (non-admin-tier) user only ever sees tasks assigned to them by default, never company-wide, unless they switch to the 'Assigned By Me' view",
      "A reminder can repeat (Never/Daily/Weekly/Monthly/Custom) — repeating only advances that same task's own reminder time, it never creates a new task",
    ],
    relatedModules: ["goals", "branches", "suppliers"],
  },
  {
    key: "reminders", name: "Reminders", route: "/tasks-goals/tasks", permissionModule: "tasks",
    aliases: ["reminder", "reminders", "remind me"],
    purpose: "A lighter version of a Task — a reminder date/time (with an optional repeat) on a Task record, not a separate list or page.",
    commonQuestions: ["Do I have any reminders today?", "Remind me to call the supplier tomorrow."],
    actions: ["Create Reminder (Title, Description, Date, Time, Repeat, an optional related item)"],
    businessRules: ["Reminders are a field on a Task record, not a separate model", "A repeating reminder only advances its own next occurrence — it never spawns a new task"],
    relatedModules: ["tasks"],
  },
  {
    key: "goals", name: "Business Goals", route: "/tasks-goals/goals", permissionModule: "goals",
    aliases: ["goal", "goals", "target", "progress", "overdue goal", "at risk"],
    purpose: "Company or branch strategic targets, one of 10 categories: Cash Collection, Branch Expansion, Debt Reduction, Revenue Growth, Inventory Improvement, Supplier Management, Team Performance, Distribution Growth, Operational Improvement, or Custom Goal (plus a few older goals still carrying a legacy category label).",
    commonQuestions: ["What's our progress toward Goal X?", "Which goals are at risk?", "Which goals are overdue?", "How much progress on debt reduction?"],
    actions: ["Create Goal (2-step: pick a category, then fill in its details)", "Edit/Delete Goal", "Sync from live data (Cash Collection, Branch Expansion, Debt Reduction only)", "Achieve/Close Goal"],
    businessRules: [
      "Progress percentage is always derived live from target vs. current value, never stored or stale",
      "\"Overdue\" is never a stored status — it's derived live from the target date, exactly like an overdue task",
      "Only Cash Collection, Branch Expansion, and Debt Reduction goals can be auto-synced from real Faraj OS data (autoTracked: true); every other category is Manual Tracking — a person enters the current value themselves",
      "A goal's current value must always be described as either \"calculated from live data\" (autoTracked) or \"manually reported\" (not autoTracked) — never presented as equivalent",
    ],
    relatedModules: ["finance", "monthly-branch-profit", "tasks"],
  },
  {
    key: "reports", name: "Reports", route: "/reports", permissionModule: "reports",
    aliases: ["report", "reports", "statement of account", "statement history"],
    purpose: "Generate and browse Supplier/Branch Statements of Account and past report files.",
    commonQuestions: ["Can I get a statement of account for Supplier X?", "Where do I find past reports?"],
    actions: ["Generate Supplier/Branch Statement of Account", "View Statement History (PDF/Excel/Print)", "View Report History"],
    businessRules: ["Exporting, printing, or deleting a report file is restricted to Super Admin/General Admin regardless of the permission matrix"],
    relatedModules: ["branches", "suppliers", "finance"],
  },
  {
    key: "user-management", name: "User Management", route: "/users", permissionModule: "user-management",
    aliases: ["user", "users", "permission", "role", "account"],
    purpose: "Create and manage user accounts, roles, and per-user permission overrides.",
    commonQuestions: ["How do I create a new user?", "How do I change someone's permissions?"],
    actions: ["Create/Edit/Delete user", "Export", "Set permissions (Permission Matrix)"],
    businessRules: ["Each user's effective permissions come from their role default plus any explicit per-user overrides"],
    relatedModules: ["settings", "audit-log"],
  },
  {
    key: "audit-log", name: "Audit Logs", route: "/audit-log", permissionModule: "audit-log",
    aliases: ["audit", "audit log", "who changed", "history"],
    purpose: "A read-only record of who did what, and when, across the system.",
    commonQuestions: ["Who changed X?", "What happened on date Y?"],
    actions: ["View audit log entries"],
    businessRules: ["Audit logs are read-only and cannot be edited or deleted through the UI"],
    relatedModules: ["user-management", "settings"],
  },
  {
    key: "system-health", name: "System Health", route: "/health-check", permissionModule: null,
    aliases: ["system health", "health check", "status"],
    purpose: "Checks the health of the database, server, application, AI service, environment configuration, and financial-integrity signals.",
    commonQuestions: ["What does System Health Check do?", "Is the AI service configured?"],
    actions: ["Run/View system health checks"],
    businessRules: ["Visible only to admin-tier roles (Super Admin, General Admin, IT Admin) — a hard rule, not governed by the per-user permission matrix"],
    relatedModules: ["settings"],
  },
  {
    key: "transaction-lookup", name: "Transaction / Reference Lookup", route: null, permissionModule: "dashboard",
    aliases: ["transaction number", "reference number", "txn", "find transaction", "transaction status"],
    purpose: "Faraj AI can look up a single transaction by its human-facing reference/transaction number (e.g. \"#1025\", \"EXP-1004\", \"BD-1004\") and report its type, status, date, amount, related entity, and who created/approved/rejected/cancelled it — a targeted lookup, never a database search.",
    commonQuestions: ["Find transaction #1025.", "What's the status of EXP-1004?", "Why is BD-1004 still pending?", "Who approved GS-1004?", "When was DD-1004 approved?"],
    actions: ["Ask Faraj AI for a specific reference number (mention the word \"transaction\"/\"reference\" or the exact prefixed code, e.g. \"EXP-1004\")"],
    businessRules: [
      "Only the exact reference number formats this app already generates are recognized — a bare number under 1001, or a database id, is never treated as a transaction reference",
      "A bare number (no letter prefix) can genuinely match more than one transaction type at once (Supplier/Customer/Declarer Payment and Customer Sale all share the same numbering convention) — Faraj AI will never guess which one; it names the matching types and asks which one you mean",
      "Faraj AI only ever searches transaction types you're personally authorized to view — an unauthorized reference is reported as \"not found,\" never as \"found but restricted\"",
      "This is a read-only lookup — Faraj AI cannot approve, edit, void, or otherwise change a transaction",
    ],
    relatedModules: ["suppliers", "customers", "declarers", "branches", "expenses"],
  },
  {
    key: "faraj-ai", name: "Faraj AI", route: null, permissionModule: "dashboard",
    aliases: ["faraj ai", "assistant", "chatbot"],
    purpose: "The in-app AI business assistant — a chat panel opened from the top navigation, not a standalone page.",
    commonQuestions: ["What can Faraj AI do?", "How do I use voice input?"],
    actions: ["Ask a question by typing or voice", "Listen to a spoken answer", "Give 👍/👎 feedback", "Start a New Conversation"],
    businessRules: ["Faraj AI only ever uses data the asking user is personally authorized to see", "Faraj AI never invents figures — everything it reports comes from the same canonical calculations used elsewhere in the app"],
    relatedModules: [],
  },
  {
    key: "products", name: "Products", route: "/products", permissionModule: "products",
    aliases: ["product", "products", "catalog", "catalogue", "barcode"],
    purpose: "The product catalog — name, category, base cost, currency, unit, and barcode. Base cost is set by Head Office; branch-level selling price is a separate feature (Branch Pricing).",
    commonQuestions: ["Which products do we have?", "Do we have enough stock of this product?"],
    actions: ["Add Product", "Edit Product (inline)", "Export"],
    businessRules: ["Products owns the catalog/base cost/currency only — branch selling price is a separate permission and feature (Branch Pricing)", "Stock levels themselves live on Inventory, not here"],
    relatedModules: ["inventory", "branch-pricing"],
  },
  {
    key: "settings", name: "Settings", route: "/settings", permissionModule: "settings",
    aliases: ["settings", "company settings", "currency settings", "backup", "danger zone"],
    purpose: "Company profile and currency configuration, branch record management (create/edit branches), data backup, an audit log preview, and (for admin-tier roles) System Health and destructive data-reset tools.",
    commonQuestions: ["How do I create a new branch?", "Where do I change company settings?", "How do I back up the data?"],
    actions: ["Edit Company Profile/Logo", "Manage Currencies", "Create/Edit Branch (name, manager, color, type)", "Back Up Data", "View recent Audit Log entries", "Change My Password (open to every user)"],
    businessRules: [
      "Company/Currencies/Branch management/Backup/the Audit Log preview require settings:view",
      "System Health Check additionally requires an admin-tier role (Super Admin, General Admin, or IT Admin)",
      "Danger Zone (Cash Reset, System Reset) is Super Administrator only — not even General Admin or IT Admin",
      "'My Account' (changing your own password) is available to every signed-in user regardless of any settings permission",
    ],
    relatedModules: ["branches", "user-management", "audit-log", "system-health"],
  },
  {
    key: "monthly-branch-profit", name: "Branch Performance", route: "/monthly-branch-profit", permissionModule: "monthly-branch-profit",
    aliases: ["monthly profit", "branch performance", "profit entry", "monthly branch profit"],
    purpose: "The official, manually-entered monthly profit/loss record per branch, plus a live month-to-date performance comparison and a 12-month trend.",
    commonQuestions: ["What was Branch X's profit last month?", "How is Branch X performing this month?"],
    actions: ["New Profit Entry", "Set Opening Balance", "Export"],
    businessRules: ["Restricted to Super Admin and General Admin only — deliberately excludes IT Admin, unlike every other admin-tier gate in this app", "The official monthly profit figure is manually entered, distinct from the live performanceScore/trend figures Faraj AI can already compute"],
    relatedModules: ["branches", "finance", "goals"],
  },
  {
    key: "branch-pricing", name: "Branch Pricing", route: "/inventory", permissionModule: "branch-pricing",
    aliases: ["selling price", "branch price", "branch pricing"],
    purpose: "Governs only the Selling Price column inside the Branch Stock table on the Inventory page — not a separate page of its own.",
    commonQuestions: ["Where do I set a branch's selling price?", "Can the warehouse manager see selling prices?"],
    actions: ["Set/Edit selling price per branch (inside Branch Stock on Inventory)"],
    businessRules: ["A Warehouse Manager (Inventory Officer role) deliberately has no grant on this at all, even though they can see stock quantities", "Distinct from Products' base cost — this is the branch-facing selling price only"],
    relatedModules: ["inventory", "products"],
  },
];

// Bridges the data layer (a fetched BusinessContext SectionKey) back to the knowledge layer (a
// ModuleKnowledge entry) — used when a system-help-style follow-up ("Where can I see that?")
// doesn't match any alias on its own but the conversation was just discussing a specific section;
// see app/aiActions.ts's system-help branch.
export const SECTION_TO_KNOWLEDGE_KEYS: Record<SectionKey, string[]> = {
  cash: ["finance"],
  branches: ["branches", "branch-cash-collection"],
  suppliers: ["suppliers", "supplier-payments"],
  customers: ["customers"],
  declarers: ["declarers"],
  goodsSettlements: ["suppliers"],
  inventory: ["inventory", "warehouse-stock", "products"],
  expenses: ["expenses"],
  tasks: ["tasks", "reminders"],
  goals: ["goals"],
};

export function findModuleKnowledge(key: string): ModuleKnowledge | undefined {
  return MODULE_KNOWLEDGE.find((m) => m.key === key);
}

// Alias/name substring match against the raw question text — deliberately simple (no stemming,
// no fuzzy matching) since the alias lists above were written to cover the phrasings users
// actually type. Returns every module that matched at least one alias, most-specific (longest
// alias matched) first, so a caller can just take the top few.
export function searchModuleKnowledge(text: string): ModuleKnowledge[] {
  const q = text.toLowerCase();
  const scored = MODULE_KNOWLEDGE
    .map((m) => ({ m, hit: m.aliases.filter((a) => q.includes(a)).sort((a, b) => b.length - a.length)[0] ?? null }))
    .filter((r) => r.hit !== null) as { m: ModuleKnowledge; hit: string }[];
  return scored.sort((a, b) => b.hit.length - a.hit.length).map((r) => r.m);
}

// Renders one or more knowledge entries into plain text for the SYSTEM_HELP prompt (lib/ai.ts) —
// never business data, just the module's own real purpose/actions/rules (+ related modules, so
// the model can proactively point sideways, e.g. "See also: Finance, Tasks").
export function renderKnowledgeForPrompt(entries: ModuleKnowledge[]): string {
  return entries.map((m) => {
    const relatedNames = m.relatedModules.map((k) => findModuleKnowledge(k)?.name).filter((n): n is string => !!n);
    return [
      `Module: ${m.name}${m.route ? ` (${m.route})` : ""}`,
      `Purpose: ${m.purpose}`,
      `Actions available: ${m.actions.join("; ")}`,
      `Business rules: ${m.businessRules.join("; ")}`,
      ...(relatedNames.length ? [`Related modules: ${relatedNames.join(", ")}`] : []),
    ].join("\n");
  }).join("\n\n");
}
