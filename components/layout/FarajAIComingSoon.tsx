"use client";
import { createPortal } from "react-dom";
import Modal from "@/components/shared/Modal";
import Icon from "@/components/shared/Icon";

// The temporary Faraj AI notice (2026-10-02) — shown by Topbar's Faraj AI button for every role
// while lib/featureFlags.ts's FARAJ_AI_CHAT_ENABLED is false. Pure presentation: it imports no AI
// action, sends no request, never navigates and never reads the provider configuration, so it
// looks the same whether or not an API key is set. Built on the shared Modal (Escape /
// click-outside / focus / body-scroll-lock handling).
//
// Rendered through a portal straight into <body>, exactly like FarajAIPanel: this is triggered
// from inside the sticky Topbar, and .topbar's `backdrop-filter` makes it the containing block
// for any `position:fixed` descendant — rendered inline, the overlay was trapped inside the
// topbar's own box (clipped, drawn under the page, looking like "another page opening behind
// it"). From <body> the .overlay backdrop (z-index 100, above the topbar's 40/60 and the
// sidebar) covers the whole viewport and centres the dialog over whatever page is open.
export default function FarajAIComingSoon({ onClose }: { onClose: () => void }) {
  if (typeof document === "undefined") return null;
  return createPortal(
    <Modal icon="spark" title="Faraj AI" maxWidth={520} onClose={onClose}
      footer={<><div className="spacer" /><button type="button" className="btn btn-primary" onClick={onClose} autoFocus>Close</button></>}>
      <div className="fai-soon" role="status" aria-live="polite">
        <div className="fai-soon-art" aria-hidden>
          <span className="fai-soon-ring" />
          <span className="fai-soon-ring fai-soon-ring-2" />
          <span className="fai-soon-core"><Icon name="spark" size={34} stroke={2} /></span>
        </div>
        <span className="fai-soon-badge"><i />Coming Soon</span>
        <h2 className="fai-soon-title">Faraj AI — Coming Soon</h2>
        <p className="fai-soon-text">We&apos;re working on the next version of Faraj AI.</p>
        <p className="fai-soon-text">A smarter, more powerful AI experience is coming soon to help you work more efficiently across Faraj OS.</p>
        <p className="fai-soon-text fai-soon-muted">Stay tuned. Faraj AI is currently under development.</p>
      </div>
    </Modal>,
    document.body,
  );
}
