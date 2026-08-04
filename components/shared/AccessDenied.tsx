import Icon from "@/components/shared/Icon";

// `hint` controls the "Contact your administrator" line — on by default (this is a permission
// wall in the overwhelming majority of call sites), but a few call sites reuse this component
// for a "this record no longer exists" message instead, where telling the user to contact an
// admin for access would be confusing (there's nothing to grant access to).
export default function AccessDenied({ module, reason, hint = true }: { module: string; reason?: string; hint?: boolean }) {
  return (
    <div className="card"><div className="empty" style={{ padding: "48px 24px" }}>
      <Icon name="lock" className="ico" size={48} stroke={1.5} />
      <div style={{ fontWeight: 700, fontSize: 18, color: "var(--text)", marginTop: 6 }}>Access Restricted</div>
      <div style={{ margin: "6px auto 0", maxWidth: 380, fontSize: 13.5, lineHeight: 1.55 }}>
        {reason ?? <>Your role doesn&apos;t have permission to view {module}.</>}
      </div>
      {hint && (
        <div style={{ margin: "10px auto 0", maxWidth: 380, fontSize: 12.5, color: "var(--muted)" }}>
          Contact your administrator if you need access.
        </div>
      )}
    </div></div>
  );
}
