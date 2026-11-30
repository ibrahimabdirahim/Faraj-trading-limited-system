import Link from "next/link";
import Icon from "@/components/shared/Icon";

// The four Branch Manager actions (2026-10-01 "Branch Manager screen redesign"; mobile tiles
// 2026-10-02). Each tile is a link to a /branch-manager/* page that composes the EXISTING Admin
// workflow for the manager's own branch — never a new action, form or record:
//   Receive Goods     → the EXISTING Admin Goods Dispatch form and action (BranchGoodsDispatch),
//                       branch fixed to the manager's own; `?new=1` opens each form at once
//   Make Payment      → the existing Branch Payment form and action
//   Goods Settlement  → the existing Goods Settlement form and action
//   Branch Expense    → the branch's own recordkeeping list (BranchExpenseRecord — no balance effect)
// Make Payment / Goods Settlement / Branch Expense need branches:create (the destination actions'
// own gate); hiding a tile is presentation only — the server rejects an unauthorized call anyway.
// Layout: a 2-column grid on phones, 4 across on desktop (.bm-qa-grid); each tile is one solid
// colour per workflow (.bm-qa.tone-*), icon, title, one-line description and a chevron.
export const BRANCH_MANAGER_ACTIONS = [
  { href: "/branch-manager/receive-goods?new=1", label: "Receive Goods", sub: "Record goods from dispatch", icon: "box", tone: "info", needsCreate: false },
  { href: "/branch-manager/payments?new=1", label: "Make Payment", sub: "Record cash collections", icon: "coins", tone: "good", needsCreate: true },
  { href: "/branch-manager/goods-settlement?new=1", label: "Goods Settlement", sub: "Settle dispatched goods", icon: "check", tone: "warn", needsCreate: true },
  { href: "/branch-manager/expense?new=1", label: "Branch Expense", sub: "Record branch expenses (non-financial)", icon: "file", tone: "purple", needsCreate: true },
] as const;

export default function BranchQuickActions({ branchCreate }: { branchCreate: boolean }) {
  const tiles = BRANCH_MANAGER_ACTIONS.filter((t) => !t.needsCreate || branchCreate);
  if (tiles.length === 0) return <div className="card bm-empty" style={{ padding: 16 }}>No actions available for your role.</div>;
  return (
    <nav className="bm-qa-grid" aria-label="Branch actions">
      {tiles.map((t) => (
        <Link key={t.label} href={t.href} className={`bm-qa tone-${t.tone}`}>
          <span className="bm-qa-ico"><Icon name={t.icon} size={22} /></span>
          <span className="bm-qa-title">{t.label}</span>
          <span className="bm-qa-sub">{t.sub}<Icon name="chevronDown" size={14} className="bm-qa-chev" /></span>
        </Link>
      ))}
    </nav>
  );
}
