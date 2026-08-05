import Icon from "@/components/shared/Icon";

// Generalizes the `.card > .empty` pattern already used consistently (if hand-duplicated) across
// every table's empty branch (PurchasesTable, ProductsTable, ExpensesTable, DistributionsTable,
// etc.) and by AccessDenied.tsx for its own blocked-access state.
export default function EmptyState({ icon = "box", title, description, action }: {
  icon?: string;
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="card"><div className="empty">
      <Icon name={icon} className="ico" size={44} stroke={1.5} />
      <div style={{ fontWeight: 640, fontSize: 15, color: "var(--text)" }}>{title}</div>
      {description && <div style={{ margin: "4px auto 0", maxWidth: 360 }}>{description}</div>}
      {action && <div style={{ marginTop: 12 }}>{action}</div>}
    </div></div>
  );
}
