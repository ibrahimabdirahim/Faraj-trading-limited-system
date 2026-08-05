// Generalizes the `<select className="field">` filter dropdown every table currently
// hand-writes for its own branch/supplier/product/status/category/currency filter (see
// UsersTable.tsx, DailyReportsTable.tsx) — same markup, one place to keep it consistent.
export default function EntityFilter({
  label, value, onChange, options, allLabel = "All", width,
}: {
  label?: string;
  value: string;
  onChange: (value: string) => void;
  options: { value: string; label: string }[];
  allLabel?: string;
  width?: number | string;
}) {
  return (
    <select
      className="field"
      style={{ width: width ?? "auto", maxWidth: width ? undefined : 200 }}
      value={value}
      aria-label={label}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="all">{allLabel}</option>
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}
