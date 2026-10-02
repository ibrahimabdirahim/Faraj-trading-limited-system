"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/shared/Icon";
import ThemeToggle from "@/components/layout/ThemeToggle";
import FarajAIPanel from "@/components/layout/FarajAIPanel";
import FarajAIComingSoon from "@/components/layout/FarajAIComingSoon";
import { FARAJ_AI_CHAT_ENABLED } from "@/lib/featureFlags";
import { getNotificationsAction, markAllNotificationsRead } from "@/app/actions";
import type { RequiresActionItem, RecentGroup } from "@/lib/notifications";
import { timeAgo } from "@/lib/format";
import type { SearchResult } from "@/lib/search";

const POLL_MS = 60_000;

// Grouped, action-focused bell — "Requires Action" (live counts) above "Recent" (today's
// notification log grouped by type), replacing the old flat list that repeated the same event
// ("Stock arrived — ami" x N) once per row. See getNotificationsAction (app/actions.ts) and
// lib/notifications.ts's getRequiresActionItems/getRecentNotificationTypeCounts for where this
// data actually comes from — this component only renders it. Rows are plain navigation links now
// (no more per-row markNotificationRead — a grouped row doesn't map to one notification id
// anymore); "Mark all read" still marks every unread notification read, unchanged, and the full,
// ungrouped history remains at /notifications for anyone who wants the raw log.
function NotificationBell({ initialUnread }: { initialUnread: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(initialUnread);
  const [requiresAction, setRequiresAction] = useState<RequiresActionItem[]>([]);
  const [recent, setRecent] = useState<RecentGroup[]>([]);
  const boxRef = useRef<HTMLDivElement>(null);

  // refresh() is for event handlers (below) only — never called directly from a useEffect body.
  // The effect itself defines and calls its own local poll() so the initial fetch-on-mount +
  // interval poll isn't a useCallback identifier invoked synchronously inside an effect.
  const refresh = useCallback(async () => {
    const res = await getNotificationsAction();
    setUnread(res.unread);
    setRequiresAction(res.requiresAction);
    setRecent(res.recent);
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function poll() {
      const res = await getNotificationsAction();
      if (!cancelled) { setUnread(res.unread); setRequiresAction(res.requiresAction); setRecent(res.recent); }
    }
    poll();
    const t = setInterval(poll, POLL_MS);
    return () => { cancelled = true; clearInterval(t); };
  }, []);

  useEffect(() => {
    function onClickOutside(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  async function onMarkAllRead() {
    await markAllNotificationsRead();
    refresh();
  }

  const isEmpty = requiresAction.length === 0 && recent.length === 0;

  return (
    <div ref={boxRef} style={{ position: "relative" }}>
      <button className="icon-btn" title="Notifications" aria-label="Notifications" onClick={() => setOpen((v) => !v)}>
        {unread > 0 && <span className="badge-count">{unread}</span>}
        <Icon name="bell" size={18} />
      </button>
      {open && (
        <div className="search-results notif-panel" style={{ right: 0, left: "auto", width: "min(360px, 90vw)" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 12px", borderBottom: "1px solid var(--border)", flex: "none" }}>
            <span style={{ fontSize: 12.5, fontWeight: 650 }}>Notifications</span>
            {unread > 0 && <button className="btn" style={{ padding: "3px 8px", fontSize: 11 }} onClick={onMarkAllRead}>Mark all read</button>}
          </div>

          <div className="notif-panel-body">
            {isEmpty ? (
              <div style={{ display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 2, padding: "22px 12px" }}>
                <div style={{ fontSize: 12.5, fontWeight: 650, color: "var(--good)" }}>🟢 You&apos;re all caught up</div>
                <div style={{ fontSize: 11, color: "var(--muted)" }}>No new notifications.</div>
              </div>
            ) : (
              <>
                {requiresAction.length > 0 && (
                  <div className="sa-section" style={{ padding: "8px 8px 0" }}>
                    <div className="sa-section-label">Requires Action</div>
                    {requiresAction.map((a) => (
                      <a key={a.key} href={a.href} className="sa-alert sa-alert-urgent" onClick={() => setOpen(false)}>
                        <div className="sa-alert-head"><span aria-hidden>🔴</span><span className="sa-alert-title">{a.title}</span></div>
                        <div className="sa-alert-detail">{a.detail}</div>
                        <span className="sa-alert-link">{a.linkLabel} →</span>
                      </a>
                    ))}
                  </div>
                )}
                {recent.length > 0 && (
                  <div className="sa-section" style={{ padding: "8px 8px 0" }}>
                    <div className="sa-section-label">Recent</div>
                    {recent.map((g) => (
                      <a
                        key={g.key} href={g.href} onClick={() => setOpen(false)}
                        className={`sa-alert ${g.tier === "attention" ? "sa-alert-attention" : "sa-alert-neutral"}`}
                      >
                        <div className="sa-alert-head"><span aria-hidden>{g.icon}</span><span className="sa-alert-title">{g.title}</span></div>
                        <div className="sa-alert-detail">{g.detail}</div>
                        <span className="sa-alert-link">{g.linkLabel} →</span>
                      </a>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>

          <button
            className="notif-panel-footer"
            onClick={() => { setOpen(false); router.push("/notifications"); }}
          >
            View all notifications →
          </button>
        </div>
      )}
    </div>
  );
}

// One unified entry point for every "Faraj AI" capability, per the Dashboard redesign spec —
// deliberately NOT a large Dashboard card, just this compact top-right nav menu. Only
// "Management Attention" / "Recommended Actions" are wired to something real: the exact same
// getManagementSuggestions() data already built for the Tasks & Goals module (real supplier/
// The dropdown menu this used to open (AI Business Summary / Ask About Your Business /
// Management Attention / Recommended Actions / Performance Insights / Voice Questions / Voice
// Responses as seven separate destinations) is gone by design — clicking the button now opens
// ONE unified chat panel directly. Every one of those capabilities lives inside that single
// conversation now: ask "what needs my attention" instead of reading a menu item's count, click
// the "Today's Business Summary" suggestion instead of a separate tab, use the mic inline instead
// of a "Voice Questions" menu entry that only pointed at the same input.
function FarajAIMenu({ userName }: { userName: string }) {
  const [open, setOpen] = useState(false);
  // Mounted on first click, then never unmounted again for the rest of the page's life — closing
  // just hides the panel (see FarajAIPanel's own `open` prop), which is what lets the whole
  // conversation (messages, follow-up module/period memory, feedback markers) survive close and
  // reopen using plain component state, no sessionStorage round-trip required. A real page
  // refresh still resets everything, since that destroys this component entirely.
  const [everOpened, setEverOpened] = useState(false);

  return (
    <>
      <button type="button" className="icon-btn" style={{ width: "auto", padding: "0 10px", gap: 6, display: "inline-flex", alignItems: "center" }} title="Faraj AI" aria-label="Faraj AI" aria-haspopup="dialog" aria-expanded={open} onClick={() => { setOpen(true); setEverOpened(true); }}>
        <span aria-hidden>🤖</span>
        {/* Hidden on mobile (see .fai-btn-label in globals.css) so this button shrinks to
            icon-only, matching every other top-actions button there and freeing up room for
            .topbar-brand instead of crowding it out. */}
        <span className="fai-btn-label" style={{ fontSize: 12.5, fontWeight: 650 }}>Faraj AI</span>
      </button>
      {/* Temporarily (2026-10-02, lib/featureFlags.ts) the same button opens the Coming Soon notice
          for every role instead of the chat; the panel code path is kept intact for re-enabling. */}
      {FARAJ_AI_CHAT_ENABLED
        ? everOpened && <FarajAIPanel userName={userName} open={open} onClose={() => setOpen(false)} />
        : open && <FarajAIComingSoon onClose={() => setOpen(false)} />}
    </>
  );
}

const DEBOUNCE_MS = 200;

function GlobalSearch() {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const query = q.trim();
    if (!query) return;
    const timer = setTimeout(() => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setLoading(true);
      fetch(`/api/search?q=${encodeURIComponent(query)}`, { signal: controller.signal })
        .then((r) => r.json() as Promise<{ results: SearchResult[] }>)
        .then((data) => { setResults(data.results ?? []); setLoading(false); setActiveIndex(-1); })
        .catch((e: unknown) => { if (!(e instanceof DOMException) || e.name !== "AbortError") setLoading(false); });
    }, DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [q]);

  function onChangeQuery(v: string) {
    setQ(v);
    setOpen(true);
    if (!v.trim()) { setResults([]); setLoading(false); }
  }

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") { e.preventDefault(); inputRef.current?.focus(); setOpen(true); }
    }
    function onClickOutside(e: MouseEvent) {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onClickOutside);
    return () => { document.removeEventListener("keydown", onKeyDown); document.removeEventListener("mousedown", onClickOutside); };
  }, []);

  const goTo = useCallback((r: SearchResult) => {
    setOpen(false); setQ(""); setResults([]);
    router.push(r.href);
  }, [router]);

  function onKeyDownInput(e: React.KeyboardEvent) {
    if (e.key === "Escape") { setOpen(false); inputRef.current?.blur(); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); setActiveIndex((i) => Math.min(i + 1, results.length - 1)); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); setActiveIndex((i) => Math.max(i - 1, 0)); return; }
    if (e.key === "Enter" && activeIndex >= 0 && results[activeIndex]) { goTo(results[activeIndex]); }
  }

  const grouped = results.reduce<Record<string, SearchResult[]>>((acc, r) => {
    (acc[r.module] ??= []).push(r);
    return acc;
  }, {});

  return (
    <div className="search" ref={boxRef} style={{ position: "relative" }}>
      <Icon name="search" size={15} />
      <input
        ref={inputRef}
        placeholder="Search branches, products, reports…"
        value={q}
        onChange={(e) => onChangeQuery(e.target.value)}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDownInput}
      />
      <span className="kbd">⌘K</span>

      {open && q.trim() && (
        <div className="search-results">
          {loading ? (
            <div className="search-results-empty">Searching…</div>
          ) : results.length === 0 ? (
            <div className="search-results-empty">No results for &quot;{q.trim()}&quot;</div>
          ) : (
            Object.entries(grouped).map(([module, rows]) => (
              <div key={module} className="search-results-group">
                <div className="search-results-label">{module}</div>
                {rows.map((r) => {
                  const idx = results.indexOf(r);
                  return (
                    <button
                      key={`${r.module}-${r.id}`}
                      className={`search-result-item${idx === activeIndex ? " active" : ""}`}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => goTo(r)}
                    >
                      <div className="search-result-title">{r.title}</div>
                      <div className="search-result-sub">
                        {r.subtitle}
                        {r.status && <span className="search-result-status">{r.status}</span>}
                        {r.createdAt && <span className="search-result-time">{timeAgo(new Date(r.createdAt))}</span>}
                      </div>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

// `roleKey` (2026-10-02 "Branch Manager mobile UI redesign"): the Branch Manager shell paints this
// header navy to match its sidebar (.topbar-bm — see globals.css) and shows "Faraj OS / <role>" on
// mobile, where the mockup's compact header carries the role, not the company name. Every other
// role keeps the exact header it had; nothing here reads or changes the role itself — it comes
// from the server-rendered session in app/(app)/layout.tsx.
export default function Topbar({ userName, role, roleKey, unreadNotifications, companyName }: { userName: string; role: string; roleKey?: string | null; unreadNotifications: number; companyName: string }) {
  const initials = userName.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();
  const branchManager = roleKey === "branch_manager";

  return (
    <header className={branchManager ? "topbar topbar-bm" : "topbar"}>
      <label htmlFor="mobile-nav" className="mobile-nav-btn" aria-label="Open navigation menu"><Icon name="menu" size={20} /></label>
      {/* Fills the space GlobalSearch leaves behind on mobile (.search is display:none there) —
          see .topbar-brand in globals.css, hidden by default, shown only at the mobile breakpoint.
          Two-line "Faraj OS / {companyName}" (2026-09-19 "Mobile UI Rebuild") — same brand mark
          image Sidebar's own desktop brand block and the login page already use
          (/faraj-logo-icon.png, a static public asset), not a second logo. */}
      <span className="topbar-brand">
        <img src="/faraj-logo-icon.png" alt="" width={26} height={26} className="topbar-brand-mark" />
        <span className="topbar-brand-text">
          <span className="topbar-brand-title">Faraj&nbsp;OS</span>
          <span className="topbar-brand-sub">{branchManager ? role : companyName}</span>
        </span>
      </span>
      <GlobalSearch />
      <div className="top-actions">
        <NotificationBell initialUnread={unreadNotifications} />
        <FarajAIMenu userName={userName} />
        <ThemeToggle />
        {/* The daily-report creation launcher was removed from every screen (2026-10-01 "Branch Manager screen redesign"). */}
        {/* Dashboard header redesign (2026-09-16) — the visible "Ibrahim / Super Administrator"
            text block is removed from the top-right header per that ticket; the account itself
            stays reachable exactly as it already was elsewhere (Sidebar/Settings) — this was
            never a functioning dropdown trigger (no onClick), so nothing is being taken away,
            only the name/role text). title/aria-label keep the avatar identifiable without
            requiring the visible text back. */}
        <div className="top-profile" title={`${userName} · ${role}`} aria-label={`${userName}, ${role}`}>
          <div className="avatar sm">{initials}</div>
        </div>
      </div>
    </header>
  );
}
