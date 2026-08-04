"use client";
import Icon from "@/components/shared/Icon";
import { toast } from "@/lib/toast";

// `notImplemented` renders this as a visibly disabled, unclickable button instead of one that
// fires a toast and does nothing — a button that looks live but silently no-ops can read as a
// success message for an action that never happened.
export default function ToastButton({ title, message = "", label, icon, variant = "plain", className = "btn", notImplemented = false }: { title: string; message?: string; label: string; icon?: string; variant?: "primary" | "plain"; className?: string; notImplemented?: boolean }) {
  if (notImplemented) {
    return (
      <button className={`${className} ${variant === "primary" ? "btn-primary" : ""}`} disabled title="Not available yet" style={{ opacity: 0.55, cursor: "not-allowed" }}>
        {icon && <Icon name={icon} className="ico" size={16} />}{label}
      </button>
    );
  }
  return (
    <button className={`${className} ${variant === "primary" ? "btn-primary" : ""}`} onClick={() => toast(title, message)}>
      {icon && <Icon name={icon} className="ico" size={16} />}{label}
    </button>
  );
}
