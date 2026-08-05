// Same bare `<input type="checkbox">` + `accentColor: var(--brand)` convention already used by
// PermissionMatrixForm's permission grid — kept as plain markup (no wrapping label/box styling)
// so it drops into a table cell without disturbing row height/padding.
export default function RowCheckbox({ checked, indeterminate, onChange, label }: {
  checked: boolean;
  indeterminate?: boolean;
  onChange: () => void;
  label: string;
}) {
  return (
    <input
      type="checkbox"
      checked={checked}
      ref={(el) => { if (el) el.indeterminate = !!indeterminate; }}
      onChange={onChange}
      aria-label={label}
      style={{ accentColor: "var(--brand)", width: 15, height: 15, cursor: "pointer" }}
    />
  );
}
