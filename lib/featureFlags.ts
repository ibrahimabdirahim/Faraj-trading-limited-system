// Feature flags — plain constants, safe to import from server and client code alike.
//
// FARAJ_AI_CHAT_ENABLED (2026-10-02 "Temporarily replace Faraj AI with a Coming Soon message"):
// while the next version of Faraj AI is being prepared, every visible Faraj AI entry point opens
// the Coming Soon notice (components/layout/FarajAIComingSoon.tsx) instead of the chat panel. The
// chat implementation, its server actions (app/aiActions.ts), provider configuration, saved
// settings and analytics data are all left exactly in place — nothing is deleted or disabled on
// the server. To bring Faraj AI back, flip this to `true`: components/layout/Topbar.tsx mounts the
// existing FarajAIPanel again and the notice is simply never rendered.
export const FARAJ_AI_CHAT_ENABLED = false;
