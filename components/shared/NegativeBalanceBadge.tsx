import Icon from "@/components/shared/Icon";

// Small pill flagging a negative cash balance — Available Cash is allowed to go negative (see
// the Negative Balance business rule), so this is purely informational, never a block. Same
// inline-badge shape as the status/type badges elsewhere in the app (e.g.
// CurrencyConversionHistory's StatusBadge), reusing --crit/--crit-soft since red is already
// this app's "blocked/danger" token everywhere else.
export default function NegativeBalanceBadge() {
  return (
    <span style={{
      display: "inline-flex", alignItems: "center", gap: 3, padding: "2px 7px", borderRadius: 20,
      fontSize: 9.5, fontWeight: 700, whiteSpace: "nowrap", marginLeft: 6,
      background: "var(--crit-soft)", color: "var(--crit)",
    }}>
      <Icon name="alert" size={9} />
      Negative Balance
    </span>
  );
}
