"use client";
import { Component, type ReactNode } from "react";
import { useRouter } from "next/navigation";

// One failing widget never takes the whole Branch Manager Dashboard down — the boundary renders a
// localized message with a Retry that re-requests the page's server data.
function RetryNotice({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="card bm-widget-error" role="alert">
      <div style={{ fontWeight: 650, marginBottom: 6 }}>Unable to load this information.</div>
      <button type="button" className="btn" onClick={onRetry}>Retry</button>
    </div>
  );
}

function RetryWithRouter() {
  const router = useRouter();
  return <RetryNotice onRetry={() => router.refresh()} />;
}

export default class WidgetErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <RetryWithRouter />;
    return this.props.children;
  }
}

// Server-side section failures (the loader's own allSettled) share the same look.
export function WidgetError() {
  return <RetryWithRouter />;
}
