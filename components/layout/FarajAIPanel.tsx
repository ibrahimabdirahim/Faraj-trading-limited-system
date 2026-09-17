"use client";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import Icon from "@/components/shared/Icon";
import { askFarajAI, submitAiFeedback, type FeedbackType, type FeedbackReason } from "@/app/aiActions";
import { getTaskWizardOptions } from "@/app/actions";
import type { LinkType, ConversationTurn, SuggestedTask } from "@/lib/ai";
import type { DateRangePreset } from "@/lib/metrics";
import type { EntityScope } from "@/lib/aiConversationContext";
import CreateTaskWizard from "@/components/tasksGoals/CreateTaskWizard";

// Web Speech API — not part of TypeScript's standard DOM lib. Minimal shape for what this file
// actually uses (voice input only; no vendor SDK, no new dependency).
interface SpeechRecognitionResult0 { transcript: string }
interface SpeechRecognitionResultItem { 0: SpeechRecognitionResult0; length: number }
interface SpeechRecognitionEvent extends Event { results: { [i: number]: SpeechRecognitionResultItem; length: number } }
interface SpeechRecognitionErrorEvent extends Event { error: string }
interface SpeechRecognitionLike extends EventTarget {
  lang: string; interimResults: boolean; maxAlternatives: number;
  onresult: ((e: SpeechRecognitionEvent) => void) | null;
  onerror: ((e: SpeechRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start(): void; stop(): void;
}
declare global {
  interface Window {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  }
}

// linkType is mostly mapped to a LIST page, never a per-record URL — most of this app has no
// /branches/[id] or /suppliers/[id] route (branch/supplier detail is a modal opened from within
// those list pages, not a standalone URL), so a per-record deep link would just 404. Faraj AI
// still names the specific branch/supplier/task in its own text; the link only gets the user to
// the right screen to find it. "tasks"/"goals" are the exception — real /tasks-goals/tasks/[id]
// and /tasks-goals/goals/[id] routes exist AND BusinessContext now carries each row's own id, so
// LinkChip below builds a per-record URL for those two when a linkId is actually given.
// "expenses" also has a real [id] route, but BusinessContext has no per-record listing to
// source a linkId from — it deliberately stays list-page-only.
const LINK_HREF: Record<Exclude<LinkType, null>, string> = {
  branch: "/branches", supplier: "/suppliers", customer: "/customers", declarer: "/suppliers/declarers", tasks: "/tasks-goals/tasks", reports: "/reports",
  finance: "/finance", expenses: "/finance/expenses", inventory: "/inventory", products: "/products",
  goals: "/tasks-goals/goals",
  "daily-reports": "/reports-daily", "monthly-branch-profit": "/monthly-branch-profit",
};
const LINK_LABEL: Record<Exclude<LinkType, null>, string> = {
  branch: "View Branches", supplier: "View Suppliers", customer: "View Customers", declarer: "View Declarers", tasks: "View Tasks", reports: "View Reports",
  finance: "View Finance", expenses: "View Expenses", inventory: "View Inventory", products: "View Products",
  goals: "View Goals",
  "daily-reports": "View Daily Reports", "monthly-branch-profit": "View Branch Performance",
};
// Only these two types have both a real [id] route and a real id field in the data — every other
// type stays list-page-only (see comment above).
const PER_ID_LINK_TYPES: Exclude<LinkType, null>[] = ["tasks", "goals"];
function LinkChip({ linkType, linkId }: { linkType: LinkType; linkId?: string | null }) {
  if (!linkType) return null;
  const href = linkId && PER_ID_LINK_TYPES.includes(linkType) ? `${LINK_HREF[linkType]}/${linkId}` : LINK_HREF[linkType];
  return <a href={href} className="mini-btn">{LINK_LABEL[linkType]} →</a>;
}

// A small, deliberately narrow markdown subset — the model is instructed (lib/ai.ts's
// questionSchemaInstruction) to write in exactly this shape when a business answer has more than
// one fact to present: "### Heading", "**bold**", and "- " bullet lines. No external markdown
// library — this only ever needs to understand what the model is told to produce, and hand-
// rolling it means every token stays a real React text node (never dangerouslySetInnerHTML), so
// there's no injection surface no matter what text the model returns.
//
// A "| a | b |" table is deliberately NOT rendered as an HTML <table> — a real table risks
// horizontal overflow on a 390px phone. Table-shaped input is instead flattened into
// "**label:** value" bullet rows, which reads the same and never overflows.
function renderInline(text: string, keyPrefix: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*)/g).filter((p) => p !== "");
  return parts.map((part, i) =>
    part.startsWith("**") && part.endsWith("**") && part.length > 4
      ? <strong key={`${keyPrefix}-${i}`}>{part.slice(2, -2)}</strong>
      : <span key={`${keyPrefix}-${i}`}>{part}</span>
  );
}
function isTableRow(line: string): boolean {
  return /^\|.*\|$/.test(line);
}
function isTableSeparatorRow(line: string): boolean {
  return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$/.test(line);
}
function splitTableRow(line: string): string[] {
  return line.replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
}
function renderAnswerBody(text: string): React.ReactNode {
  const lines = text.split("\n");
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let key = 0;
  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (trimmed === "") { i++; continue; }

    if (trimmed.startsWith("#### ")) {
      blocks.push(<div key={key} className="fai-subheading">{renderInline(trimmed.slice(5), `s${key++}`)}</div>);
      i++; continue;
    }
    if (trimmed.startsWith("### ")) {
      blocks.push(<div key={key} className="fai-heading">{renderInline(trimmed.slice(4), `h${key++}`)}</div>);
      i++; continue;
    }
    if (trimmed.startsWith("- ") || trimmed.startsWith("• ")) {
      const items: string[] = [];
      while (i < lines.length && (lines[i].trim().startsWith("- ") || lines[i].trim().startsWith("• "))) {
        items.push(lines[i].trim().replace(/^[-•]\s+/, ""));
        i++;
      }
      blocks.push(
        <ul key={key} className="fai-bullets">
          {items.map((it, idx) => <li key={idx}>{renderInline(it, `li${key}-${idx}`)}</li>)}
        </ul>
      );
      key++;
      continue;
    }
    if (isTableRow(trimmed)) {
      const rows: string[][] = [];
      while (i < lines.length && isTableRow(lines[i].trim())) {
        const t = lines[i].trim();
        if (!isTableSeparatorRow(t)) rows.push(splitTableRow(t));
        i++;
      }
      const dataRows = rows.slice(1); // first row is the header — used only to skip, not shown
      blocks.push(
        <ul key={key} className="fai-bullets">
          {dataRows.map((r, idx) => (
            <li key={idx}>{r.length >= 2 ? <><strong>{r[0]}:</strong> {r.slice(1).join(" — ")}</> : r[0]}</li>
          ))}
        </ul>
      );
      key++;
      continue;
    }

    blocks.push(<p key={key} className="fai-para">{renderInline(trimmed, `p${key++}`)}</p>);
    i++;
  }
  return blocks;
}

// Tracks WHICH message is currently speaking (not just a bare boolean) so each message's own
// Listen/Stop button reflects its own state — clicking Listen on message B while A is playing
// stops A first (speechSynthesis.cancel()), so only one utterance ever plays at once.
function useSpeech() {
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  function speak(id: string, text: string) {
    if (typeof window === "undefined" || !window.speechSynthesis) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.onend = () => setSpeakingId((cur) => (cur === id ? null : cur));
    u.onerror = () => setSpeakingId((cur) => (cur === id ? null : cur));
    setSpeakingId(id);
    window.speechSynthesis.speak(u);
  }
  function stop() {
    if (typeof window !== "undefined") window.speechSynthesis?.cancel();
    setSpeakingId(null);
  }
  return { speakingId, speak, stop };
}

// `question` is only set on an "ai" message — the exact question that produced it, carried
// along so a 👍/👎 on that message can be submitted without re-deriving it from neighboring
// messages in the array.
type ChatMessage = { id: string; role: "user" | "ai"; text: string; linkType?: LinkType; linkId?: string | null; suggestedTask?: SuggestedTask | null; isError?: boolean; question?: string };

// The ONLY thing still kept in sessionStorage: whether this browser tab has ever shown the
// Faraj AI greeting before. Everything else (messages, conversation id, module/period memory,
// feedback markers) now lives in plain React state — the panel component mounts once (the first
// time it's opened) and is only ever hidden afterward, never unmounted, so that state survives
// close/reopen on its own without needing to round-trip through sessionStorage. A real browser
// refresh destroys the whole component tree (and this flag's sessionStorage entry survives that,
// which is what makes "Welcome back" show instead of a full re-introduction after a refresh).
const HAS_GREETED_KEY = "farajAi.hasGreeted";
function hasGreetedBefore(): boolean {
  if (typeof window === "undefined") return false;
  try { return sessionStorage.getItem(HAS_GREETED_KEY) === "1"; } catch { return false; }
}
function markGreeted(): void {
  try { sessionStorage.setItem(HAS_GREETED_KEY, "1"); } catch { /* storage unavailable */ }
}

const FEEDBACK_REASONS: { key: FeedbackReason; label: string }[] = [
  { key: "incorrect_information", label: "Incorrect information" },
  { key: "did_not_understand", label: "Didn't understand my question" },
  { key: "too_much_detail", label: "Too much detail" },
  { key: "not_enough_detail", label: "Not enough detail" },
  { key: "not_relevant", label: "Not relevant" },
  { key: "other", label: "Other" },
];

// First-open greeting varies by time of day (both the salutation and the follow-up line);
// a returning open within the same session always gets the same short "Welcome back" line.
function timeGreeting(): { hello: string; sub: string } {
  const h = new Date().getHours();
  if (h < 12) return { hello: "Good morning", sub: "I'm Faraj AI. What would you like to know?" };
  if (h < 18) return { hello: "Good afternoon", sub: "I'm Faraj AI. What's on your mind?" };
  return { hello: "Good evening", sub: "I'm Faraj AI. How can I help you today?" };
}
function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] ?? fullName;
}
function newId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

// `open` controls visibility only — the parent (Topbar) mounts this component once, on the
// first click, and never unmounts it again for the rest of the page's life; closing just sets
// `open` to false. This is deliberate: it's what makes "close, then reopen" preserve the whole
// conversation (messages, module/period memory, feedback markers) using nothing but plain React
// state — no sessionStorage round-trip needed for any of that. A real browser refresh, by
// contrast, destroys this component (and the whole page) entirely, which is exactly the "start
// fresh" behavior a refresh should have — the two actions are now naturally different because
// they're different kinds of event (a prop flipping vs. the whole JS runtime restarting), not
// because of any special-cased logic here.
export default function FarajAIPanel({ userName, open, onClose }: { userName: string; open: boolean; onClose: () => void }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState(() => newId());
  // The `usedModules` the server returned on the last business question — reused so a bare
  // follow-up ("Why?") without module keywords of its own fetches the SAME authorized data
  // section(s) again instead of falling back to "fetch everything." An array, not a single
  // value: one question can need more than one section together (e.g. cash + branches).
  const [lastModules, setLastModules] = useState<string[] | null>(null);
  // The exact period the server actually resolved and used for the last business question — this
  // is what lets a bare "Yesterday?" or "Last week" (no topic of its own) apply the NEW period to
  // the SAME topic, and what lets a content-free "Why?" keep answering about the period already
  // being discussed instead of silently resetting to today.
  const [lastPreset, setLastPreset] = useState<DateRangePreset | null>(null);
  const [lastCustomFrom, setLastCustomFrom] = useState<string | null>(null);
  const [lastCustomTo, setLastCustomTo] = useState<string | null>(null);
  // The specific branch(es)/supplier(s) the last business question actually resolved to, if any —
  // lets a bare "What about Lupundu?" (no module keyword of its own) switch WHICH branch is being
  // discussed even while the module scope (branches) stays the same. See
  // lib/aiConversationContext.ts's resolveEntityScope for how this is derived server-side.
  const [lastEntityScope, setLastEntityScope] = useState<EntityScope | null>(null);
  // The transaction/reference number ("#1025", "EXP-1004") the last turn actually resolved, if
  // any — lets a bare "When was it approved?" continue the SAME transaction lookup without the
  // user repeating the reference. See lib/aiTransactionLookup.ts for how this is re-resolved
  // fresh (never cached) on every follow-up turn.
  const [lastTransactionRef, setLastTransactionRef] = useState<string | null>(null);
  const [feedbackGiven, setFeedbackGiven] = useState<Record<string, FeedbackType>>({});
  const [reasonPickerFor, setReasonPickerFor] = useState<string | null>(null);
  // Only asked when there's an actual conversation to lose — an empty chat resets silently.
  const [confirmingNewChat, setConfirmingNewChat] = useState(false);
  // The panel has no users/branches/suppliers of its own (unlike a page-loaded list view) — these
  // are fetched lazily, ONLY once a chat answer actually includes a suggestedTask draft (see the
  // effect below), mirroring ReportWizard's own lazy-fetch-while-modal-is-open precedent rather
  // than threading these lists through Topbar/every page load.
  const [taskWizardOptions, setTaskWizardOptions] = useState<{ users: { id: string; name: string; roleName: string }[]; branches: { id: string; name: string }[]; suppliers: { id: string; name: string }[] } | null>(null);

  const [question, setQuestion] = useState("");
  const [loading, setLoading] = useState(false);
  const [listening, setListening] = useState(false);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceDiag, setVoiceDiag] = useState<string | null>(null);
  const { speakingId, speak, stop } = useSpeech();
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth" }); }, [messages, loading]);
  // Marks "this tab has seen the greeting" the moment an empty, open conversation actually shows
  // it — read fresh (not cached in state) each render via hasGreetedBefore(), so the very next
  // time this happens (another reopen, or after New Chat) picks up "Welcome back" automatically,
  // with no separate state variable to keep in sync.
  useEffect(() => {
    if (open && messages.length === 0) markGreeted();
  }, [open, messages.length]);

  useEffect(() => {
    if (taskWizardOptions) return;
    if (!messages.some((m) => m.suggestedTask)) return;
    let cancelled = false;
    getTaskWizardOptions().then((opts) => { if (!cancelled) setTaskWizardOptions(opts); }).catch(() => {});
    return () => { cancelled = true; };
  }, [messages, taskWizardOptions]);

  function newConversation() {
    setMessages([]);
    setLastModules(null);
    setLastPreset(null);
    setLastCustomFrom(null);
    setLastCustomTo(null);
    setLastEntityScope(null);
    setLastTransactionRef(null);
    setFeedbackGiven({});
    setReasonPickerFor(null);
    setConversationId(newId());
  }

  function onNewChatClick() {
    if (messages.length === 0) { newConversation(); return; }
    setConfirmingNewChat(true);
  }
  function confirmNewChat() {
    newConversation();
    setConfirmingNewChat(false);
  }

  async function giveFeedback(message: ChatMessage, type: FeedbackType, reason?: FeedbackReason) {
    setFeedbackGiven((f) => ({ ...f, [message.id]: type }));
    setReasonPickerFor(null);
    try {
      await submitAiFeedback(conversationId, message.id, message.question ?? "", message.text, type, reason);
    } catch { /* best-effort — the UI already reflects the choice either way */ }
  }

  // Recent-window conversation memory, replayed as plain text turns — capped independently of
  // the display list and again inside lib/ai.ts (defense in depth).
  function recentHistory(): ConversationTurn[] {
    return messages
      .filter((m) => !m.isError)
      .slice(-10)
      .map((m) => ({ role: m.role === "user" ? "user" : "assistant", text: m.text }));
  }

  async function send(text: string, opts: { voice?: boolean } = {}) {
    const q = text.trim();
    if (!q || loading) return;
    const history = recentHistory();
    setMessages((m) => [...m, { id: newId(), role: "user", text: q }]);
    setQuestion("");
    setLoading(true);
    try {
      const res = await askFarajAI(q, history, lastModules, lastPreset, lastCustomFrom, lastCustomTo, lastEntityScope, opts.voice ? "voice" : "text", lastTransactionRef);
      // Omitted entirely (not merely null) by branches that never touched business data
      // (greeting/general conversation/system help) — undefined means "leave the existing
      // topic/period alone," so a stray "thanks" mid-conversation doesn't reset the context.
      if (res.usedModules !== undefined) setLastModules(res.usedModules);
      if (res.usedPreset !== undefined) {
        setLastPreset(res.usedPreset);
        setLastCustomFrom(res.usedCustomFrom ?? null);
        setLastCustomTo(res.usedCustomTo ?? null);
      }
      if (res.usedEntityScope !== undefined) setLastEntityScope(res.usedEntityScope);
      if (res.usedTransactionRef !== undefined) setLastTransactionRef(res.usedTransactionRef);
      if (res.ok) {
        setMessages((m) => [...m, { id: newId(), role: "ai", text: res.answer, linkType: res.linkType, linkId: res.linkId, suggestedTask: res.suggestedTask ?? null, question: q }]);
        // Voice questions get an automatic spoken answer; typed ones stay text-only until the
        // user explicitly clicks Listen — per the spec's own interaction table.
        if (opts.voice) speak(newId(), res.answer);
      } else {
        setMessages((m) => [...m, { id: newId(), role: "ai", text: res.error, isError: true, question: q }]);
      }
    } catch {
      setMessages((m) => [...m, { id: newId(), role: "ai", text: "Faraj AI is temporarily unavailable. Please try again in a moment.", isError: true, question: q }]);
    } finally {
      setLoading(false);
    }
  }

  function mediaErrorMessage(name: string): string {
    const map: Record<string, string> = {
      NotAllowedError: "Microphone permission was denied. Please allow microphone access and try again.",
      NotFoundError: "No microphone was found on this device.",
      NotReadableError: "Your microphone is currently being used by another application.",
      SecurityError: "Microphone access requires a secure connection (HTTPS or localhost).",
      AbortError: "Microphone access was aborted. Please try again.",
    };
    return map[name] ?? `Microphone error: ${name || "unknown"}. Please try again or type your question.`;
  }

  function startSpeechRecognition(SpeechRecognitionCtor: new () => SpeechRecognitionLike) {
    const rec = new SpeechRecognitionCtor();
    rec.lang = "en-US";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (e: SpeechRecognitionEvent) => {
      const transcript = e.results[0]?.[0]?.transcript ?? "";
      if (transcript) send(transcript, { voice: true });
    };
    rec.onerror = (e: SpeechRecognitionErrorEvent) => {
      const messages: Record<string, string> = {
        "no-speech": "I couldn't hear anything. Please try again.",
        "audio-capture": "No microphone was found on this device.",
        network: "Voice recognition encountered a network problem. Please try again.",
        aborted: "Voice input was stopped.",
      };
      setVoiceDiag((d) => `${d ?? ""}\nSpeechRecognition error: ${e.error}`);
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        setVoiceError("Microphone access is allowed, but the browser's voice recognition service refused to start for this site. Try reloading the page, or type your question instead.");
      } else {
        setVoiceError(messages[e.error] ?? `Voice input error: ${e.error || "unknown"}. Please try again or type your question.`);
      }
      setListening(false);
    };
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    rec.start();
  }

  // getUserMedia is called FIRST, explicitly, as a direct diagnostic before SpeechRecognition
  // ever runs — its errors are precise standard DOMException names, unlike SpeechRecognition's
  // own "not-allowed", which conflates several unrelated causes (denied permission, insecure
  // origin, a page-level Permissions-Policy block, or its own transient service refusal) into
  // one indistinguishable signal.
  async function startListening() {
    setVoiceError(null);
    setVoiceDiag(null);
    const SpeechRecognitionCtor = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    const diag = {
      secureContext: window.isSecureContext, origin: location.origin,
      speechRecognitionSupported: !!SpeechRecognitionCtor,
      getUserMedia: "not attempted" as string,
    };
    if (!SpeechRecognitionCtor) {
      setVoiceDiag(JSON.stringify(diag, null, 2));
      setVoiceError("Voice recognition is not supported in this browser. Please use Google Chrome or type your question.");
      return;
    }
    if (!window.isSecureContext) {
      diag.getUserMedia = "skipped — insecure context";
      setVoiceDiag(JSON.stringify(diag, null, 2));
      setVoiceError(`Microphone access requires a secure connection (HTTPS or localhost) — this page is loaded from "${location.origin}", which isn't one. Open the app via http://localhost:3000 on this machine, or over HTTPS, to use voice input.`);
      return;
    }
    setListening(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop()); // release immediately — SpeechRecognition opens its own
      diag.getUserMedia = "success";
      setVoiceDiag(JSON.stringify(diag, null, 2));
      startSpeechRecognition(SpeechRecognitionCtor);
    } catch (err) {
      const name = err instanceof DOMException ? err.name : String(err);
      const message = err instanceof DOMException ? err.message : "";
      diag.getUserMedia = `${name}${message ? `: ${message}` : ""}`;
      console.log("Faraj AI voice diagnostics:", diag);
      setVoiceDiag(JSON.stringify(diag, null, 2));
      setVoiceError(mediaErrorMessage(name));
      setListening(false);
    }
  }
  function stopListening() {
    recognitionRef.current?.stop();
    setListening(false);
  }

  if (typeof document === "undefined" || !open) return null;

  const first = firstName(userName);
  const { hello, sub } = timeGreeting();
  const greetedBefore = hasGreetedBefore();
  const greetingLine = greetedBefore ? `Welcome back, ${first} 👋` : `${hello}, ${first} 👋`;
  const greetingSub = greetedBefore ? "I'm Faraj AI. What's on your mind?" : sub;

  // Rendered via a portal straight into <body> — this panel is triggered from inside the sticky
  // Topbar, and .topbar has its own `backdrop-filter` (for its glassy look), which — per the CSS
  // spec — establishes a new containing block for any `position:fixed` descendant, same as a
  // `transform` would. Without the portal, .overlay was measured trapped inside the topbar's own
  // small box instead of covering the viewport.
  return createPortal(
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal fai-modal" style={{ display: "flex", flexDirection: "column" }}>
        <div className="modal-head">
          <span aria-hidden style={{ fontSize: 20 }}>🤖</span>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ lineHeight: 1.15 }}>Faraj AI</h3>
            <div style={{ fontSize: 11, color: "var(--muted)" }}>Your Intelligent Business Assistant</div>
          </div>
          {/* No separate minimize button: the panel stays mounted (just hidden) while closed, so
              the whole conversation survives on its own — closing IS "minimizing," reopening
              resumes exactly where it left off, without a second button that would do the
              literal same thing as Close. */}
          <button className="icon-btn" style={{ marginLeft: "auto" }} onClick={onNewChatClick} title="New chat" aria-label="New chat">
            <Icon name="plus" size={16} />
          </button>
          <button className="close" onClick={onClose} title="Close" aria-label="Close">
            <Icon name="x" size={18} />
          </button>
        </div>

        {confirmingNewChat && (
          <div className="fai-confirm-banner">
            <span>Start a new conversation?</span>
            <div style={{ display: "flex", gap: 8 }}>
              <button className="mini-btn" onClick={() => setConfirmingNewChat(false)}>Cancel</button>
              <button className="btn btn-primary" style={{ padding: "4px 10px", fontSize: 12 }} onClick={confirmNewChat}>Start New Chat</button>
            </div>
          </div>
        )}

        <div className="fai-chat">
          {messages.length === 0 ? (
            <div className="fai-greeting">
              <p className="fai-greeting-line">{greetingLine}</p>
              <p className="fai-muted">{greetingSub}</p>
            </div>
          ) : (
            messages.map((m) => (
              <div key={m.id} className={`fai-msg fai-msg-${m.role}`}>
                <div className="fai-msg-label">{m.role === "user" ? "You" : "Faraj AI"}</div>
                <div className="fai-msg-bubble" style={m.isError ? { color: "var(--crit)" } : undefined}>
                  {/* User text and error messages are always plain sentences — only a real AI
                      answer is ever formatted with the lightweight markdown renderer. */}
                  {m.role === "ai" && !m.isError ? renderAnswerBody(m.text) : m.text}
                  {m.role === "ai" && !m.isError && (
                    // A visually distinct action row, separated from the answer by a hairline —
                    // this is what stops the link/Listen/feedback controls from reading as part
                    // of the answer's own text (the problem this whole row exists to fix).
                    <div className="fai-msg-actions">
                      {m.linkType && <LinkChip linkType={m.linkType} linkId={m.linkId} />}
                      <button
                        className="mini-btn"
                        onClick={() => (speakingId === m.id ? stop() : speak(m.id, m.text))}
                        title={speakingId === m.id ? "Stop" : "Listen"}
                      >
                        {speakingId === m.id ? "⏹ Stop" : "🔊 Listen"}
                      </button>
                      {feedbackGiven[m.id] ? (
                        <span className="fai-muted">Thanks for the feedback</span>
                      ) : (
                        <>
                          <button className="mini-btn" title="Helpful" aria-label="Helpful" onClick={() => giveFeedback(m, "helpful")}>👍</button>
                          <button className="mini-btn" title="Not helpful" aria-label="Not helpful" onClick={() => setReasonPickerFor((cur) => (cur === m.id ? null : m.id))}>👎</button>
                        </>
                      )}
                    </div>
                  )}
                  {reasonPickerFor === m.id && (
                    <div className="fai-feedback-reasons">
                      <div className="fai-muted" style={{ marginBottom: 4 }}>What was the problem?</div>
                      {FEEDBACK_REASONS.map((r) => (
                        <button key={r.key} className="fai-reason-btn" onClick={() => giveFeedback(m, "not_helpful", r.key)}>{r.label}</button>
                      ))}
                    </div>
                  )}
                </div>
                {/* Never writes anything by itself — clicking "Create Task" just opens
                    CreateTaskWizard pre-filled with the model's draft, exactly like
                    ManagementSuggestions' own prefill-then-human-confirms pattern. Nothing is
                    saved until the user reviews the form and explicitly submits it. */}
                {m.suggestedTask && (
                  <div className="fai-suggested-task">
                    <Icon name="spark" size={14} style={{ color: "var(--brand)", flex: "none" }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 12, fontWeight: 640 }}>Suggested task</div>
                      <div style={{ fontSize: 12, color: "var(--muted)" }}>{m.suggestedTask.title}</div>
                    </div>
                    {taskWizardOptions ? (
                      <CreateTaskWizard
                        users={taskWizardOptions.users} branches={taskWizardOptions.branches} suppliers={taskWizardOptions.suppliers}
                        prefill={m.suggestedTask}
                        trigger={<button className="btn btn-primary" style={{ flex: "none" }}>Create Task</button>}
                      />
                    ) : (
                      <button className="btn btn-primary" style={{ flex: "none" }} disabled>Loading…</button>
                    )}
                  </div>
                )}
              </div>
            ))
          )}
          {loading && (
            <div className="fai-msg fai-msg-ai">
              <div className="fai-msg-label">Faraj AI</div>
              <div className="fai-msg-bubble fai-muted" style={{ display: "flex", alignItems: "center", gap: 8 }}>
                Faraj AI is analyzing your business
                <span className="fai-typing"><i /><i /><i /></span>
              </div>
            </div>
          )}
          <div ref={endRef} />
        </div>

        {voiceError && <div className="fai-error" style={{ margin: "0 16px 8px" }}><Icon name="alert" size={14} />{voiceError}</div>}
        {voiceDiag && (
          <pre style={{ fontSize: 10.5, color: "var(--muted)", background: "var(--surface-2)", borderRadius: 6, padding: "6px 8px", margin: "0 16px 8px", whiteSpace: "pre-wrap", fontFamily: "monospace" }}>
            {voiceDiag}
          </pre>
        )}
        {listening && (
          <div className="fai-listening-banner">🎤 Listening… Speak now</div>
        )}
        <div className="fai-input-row">
          <input
            className="field" placeholder="Ask Faraj AI about your business…" value={question}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") send(question); }}
            disabled={loading}
          />
          <button className={`icon-btn fai-mic ${listening ? "fai-listening" : ""}`} title="Ask by voice" aria-label="Ask by voice" onClick={listening ? stopListening : startListening} disabled={loading}>🎤</button>
          <button className="btn btn-primary" onClick={() => send(question)} disabled={loading || !question.trim()} title="Send" aria-label="Send">➤</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
