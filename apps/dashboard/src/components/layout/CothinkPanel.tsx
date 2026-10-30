import { useEffect, useRef, useState } from "react";
import { Badge, Button } from "@cloudflare/kumo";
import {
  ArrowDownIcon,
  BrainIcon,
  ClockCounterClockwiseIcon,
  PaperPlaneRightIcon,
  PlugsIcon,
  PlusIcon,
  XIcon,
} from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "../../lib/api/client";
import {
  queryKeys,
  useCothinkHistory,
  useCothinkSessions,
  useSupervisorFeed,
  useSupervisorSettings,
} from "../../lib/api/queries";
import { useLive } from "../../lib/live";
import { useRepo } from "../../lib/repo-context";
import { SkeletonLine } from "../ui/Skeleton";
import { ChatText } from "../ui/ChatText";
import type { CothinkSession, CothinkTurn } from "../../lib/api/types";

/** Compact relative time for feed/chat rows ("12s", "4 min", "2h"). Minutes
 *  are spelled out because an uppercased "4M" on screen reads as million. */
function ago(ts: number): string {
  const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** Note styles: the decision sits on the one accent, everything else stays neutral. */
const NOTE_STYLE: Record<string, string> = {
  "supervisor.verdict": "border-[#ff5e1f]/40 bg-[#ff5e1f]/10 text-[#ff5e1f]",
  "supervisor.warning": "border-kumo-warning/40 bg-kumo-warning/10 text-kumo-warning",
  "supervisor.note": "border-kumo-hairline bg-kumo-fill text-kumo-subtle",
};

/** Plain-language labels for note kinds (no internal terms on screen). */
const NOTE_LABEL: Record<string, string> = {
  verdict: "decision",
  warning: "warning",
  note: "note",
  wake: "wake",
};

/**
 * Header toggle — opens/closes the docked cothink column. The dot marks a
 * deployment with no Thinker connected yet.
 */
export function CothinkToggle({
  open,
  onToggle,
}: {
  open: boolean;
  onToggle: () => void;
}) {
  const settings = useSupervisorSettings();
  const connected = settings.data?.connected ?? false;
  return (
    <Button
      variant="ghost"
      size="sm"
      icon={BrainIcon}
      aria-label="Cothink chat"
      aria-expanded={open}
      title="Chat with the Thinker and follow its notes"
      onClick={onToggle}
      className={open ? "text-kumo-brand" : undefined}
    >
      <span className="hidden lg:inline">Cothink</span>
      {!connected && settings.data ? (
        <span className="ml-1 inline-flex size-1.5 rounded-full bg-kumo-control" aria-hidden />
      ) : null}
    </Button>
  );
}

/**
 * Cothink — a docked right column, not a floating dropdown (P2 sessions).
 *
 * - Layout: takes its own column on desktop while the main view animates to
 *   its remaining width; full-width sheet below 768px. Lives in AppShell, so
 *   it persists across routes. Background is `bg-kumo-base` — a solid Kumo
 *   token (`kumo-surface` does not exist and rendered transparent).
 * - Sessions: "New session" starts a blank thread; the history list switches
 *   between past threads, each replaying its durable transcript from the
 *   Thinker. Sessions are per signed-in person.
 * - Not connected: the column shows the connect card (URL + token → saved to
 *   settings) plus a "Request setup" email button for deployments with no
 *   Thinker available at all.
 * - Copy rule: plain language only. No internal names, no em dashes.
 */
export function CothinkPanel({
  open,
  onClose,
  signedIn,
}: {
  open: boolean;
  onClose: () => void;
  signedIn: boolean;
}) {
  const { repo } = useRepo();
  const { autoRefresh, setAutoRefresh } = useLive();
  const queryClient = useQueryClient();

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showSessions, setShowSessions] = useState(false);
  const [turns, setTurns] = useState<CothinkTurn[]>([]);
  const [draft, setDraft] = useState("");
  const [thinking, setThinking] = useState(false);
  const [starting, setStarting] = useState(false);
  // Local sends win over refetches for the thread they belong to.
  const dirty = useRef(false);
  const seededFor = useRef<string | null>(null);
  // Transcript scroll: follow new replies only while the reader is already
  // at the bottom; if they scrolled up, count arrivals and surface a bar.
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const stickRef = useRef(true);
  const [unseen, setUnseen] = useState(0);

  /** Click-to-latest: smooth scroll and re-arm the follow. */
  const jumpToLatest = () => {
    const el = scrollRef.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    stickRef.current = true;
    setUnseen(0);
  };

  const settings = useSupervisorSettings();
  const connected = settings.data?.connected ?? false;

  const sessionsQuery = useCothinkSessions(open && signedIn);
  const sessions = sessionsQuery.data ?? [];
  // Active thread = the picked one if still listed, else the most recent.
  const activeId =
    (selectedId && sessions.some((s) => s.id === selectedId) ? selectedId : sessions[0]?.id) ??
    null;
  const activeTitle =
    sessions.find((s) => s.id === activeId)?.title || (activeId ? "Untitled session" : "");

  const history = useCothinkHistory(open && connected && signedIn, activeId ?? undefined);
  const feed = useSupervisorFeed(repo, 20);
  const notes = feed.data ?? [];

  // Seed the transcript from durable history whenever the active thread
  // changes; after a local send (dirty), keep the local turns in place.
  useEffect(() => {
    if (seededFor.current !== activeId) {
      dirty.current = false;
      seededFor.current = activeId;
      setTurns(history.data ?? []);
      stickRef.current = true; // a fresh thread starts pinned to the latest
      setUnseen(0);
    } else if (!dirty.current && history.data) {
      setTurns(history.data);
    }
  }, [activeId, history.data]);

  // Follow new turns only when already at the bottom; otherwise surface the
  // "new messages" bar so reading history is never interrupted.
  useEffect(() => {
    if (stickRef.current) {
      const el = scrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
      setUnseen(0);
    } else if (turns.length > 0) {
      setUnseen((n) => n + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turns.length, activeId]);

  /** Track whether the reader is at the bottom; that arms the follow. */
  const onTranscriptScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    stickRef.current = atBottom;
    if (atBottom) setUnseen(0);
  };

  const startNew = async () => {
    if (starting) return;
    setStarting(true);
    try {
      const created = await apiFetch<CothinkSession>("/cothink/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      setSelectedId(created.id);
      setShowSessions(false);
      seededFor.current = created.id;
      dirty.current = false;
      setTurns([]);
      void queryClient.invalidateQueries({ queryKey: queryKeys.cothinkSessions });
    } finally {
      setStarting(false);
    }
  };

  const send = async () => {
    const message = draft.trim();
    if (!message || thinking || !signedIn) return;
    setDraft("");
    setThinking(true);
    // The operator's message shows immediately: the Thinker turn takes
    // seconds, and a sent message must not wait for its reply to appear.
    // Marking the thread dirty up front keeps history refetches from
    // clobbering the optimistic turn.
    dirty.current = true;
    stickRef.current = true; // your own send always jumps to the latest
    setTurns((t) => [...t, { role: "user", text: message, at: Date.now() }]);
    try {
      // No thread yet? The first send starts one (like a fresh messenger).
      let id = activeId;
      if (!id) {
        const created = await apiFetch<CothinkSession>("/cothink/sessions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        });
        setSelectedId(created.id);
        id = created.id;
        seededFor.current = created.id; // the optimistic turn belongs here
        void queryClient.invalidateQueries({ queryKey: queryKeys.cothinkSessions });
      }
      const { reply } = await apiFetch<{ reply: string }>("/cothink", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ message, sessionId: id }),
      });
      setTurns((t) => [...t, { role: "thinker", text: reply, at: Date.now() }]);
      // First message named the thread; recency moved. Refresh the list.
      void queryClient.invalidateQueries({ queryKey: queryKeys.cothinkSessions });
      // The Thinker likely posted notes while answering.
      if (repo) void queryClient.invalidateQueries({ queryKey: queryKeys.supervisor(repo) });
    } catch (err) {
      setTurns((t) => [
        ...t,
        {
          role: "thinker",
          text: `Could not reach the Thinker: ${err instanceof Error ? err.message : String(err)}`,
          at: Date.now(),
        },
      ]);
    } finally {
      setThinking(false);
    }
  };

  return (
    <aside
      aria-hidden={!open}
      className={`shrink-0 overflow-hidden transition-[width] duration-300 ease-out max-md:fixed max-md:inset-0 max-md:z-40 ${
        open ? "w-full md:w-[400px]" : "invisible w-0 max-md:hidden"
      }`}
    >
      <div className="flex h-full w-full flex-col border-l border-kumo-hairline bg-kumo-base md:w-[400px]">
        {/* Column header: thread title + session controls + close. */}
        <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-kumo-hairline px-2.5">
          <span className="text-[10px] font-semibold uppercase tracking-wide text-kumo-subtle">
            Cothink
          </span>
          <span className="shrink-0" title="You are talking to the platform supervisor">
            <Badge className={`border ${NOTE_STYLE["supervisor.verdict"]}`}>Supervisor</Badge>
          </span>
          {activeTitle && signedIn && connected ? (
            <span className="min-w-0 truncate text-xs text-kumo-default">{activeTitle}</span>
          ) : null}
          <div className="ml-auto flex shrink-0 items-center gap-0.5">
            <Button
              variant="ghost"
              size="sm"
              icon={ClockCounterClockwiseIcon}
              aria-label="Session history"
              title="Session history"
              disabled={!signedIn}
              className={showSessions ? "text-kumo-brand" : undefined}
              onClick={() => setShowSessions((v) => !v)}
            />
            <Button
              variant="ghost"
              size="sm"
              icon={PlusIcon}
              aria-label="New session"
              title="New session"
              disabled={!signedIn || !connected || starting}
              loading={starting}
              onClick={() => void startNew()}
            />
            <Button
              variant="ghost"
              size="sm"
              icon={XIcon}
              aria-label="Close"
              title="Close"
              onClick={onClose}
            />
          </div>
        </div>

        {!signedIn ? (
          <p className="flex flex-1 items-center justify-center px-6 text-center text-xs text-kumo-subtle">
            Sign in to talk to the Thinker. Your sessions are private to you.
          </p>
        ) : settings.isLoading ? (
          <div className="space-y-2.5 p-3" aria-hidden>
            <SkeletonLine width={65} height={12} />
            <SkeletonLine width={85} height={12} />
            <SkeletonLine width={45} height={12} />
          </div>
        ) : !connected ? (
          <ConnectCard
            onConnected={() => {
              void queryClient.invalidateQueries({ queryKey: queryKeys.supervisorSettings });
              void queryClient.invalidateQueries({ queryKey: queryKeys.cothinkHistory });
              void queryClient.invalidateQueries({ queryKey: queryKeys.cothinkSessions });
              seededFor.current = null;
            }}
          />
        ) : showSessions ? (
          /* Session history: switch threads, each with its own saved chat. */
          <div className="flex-1 overflow-y-auto space-y-1.5 p-2">
            {sessionsQuery.isLoading ? (
              <SessionRowsSkeleton />
            ) : sessions.length === 0 ? (
              <p className="px-2 py-6 text-center text-xs text-kumo-subtle">
                No sessions yet. Start one and it will be saved here.
              </p>
            ) : (
              sessions.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => {
                    setSelectedId(s.id);
                    setShowSessions(false);
                  }}
                  className={`w-full rounded-md border px-2.5 py-2 text-left transition-colors ${
                    s.id === activeId
                      ? "border-[#ff5e1f]/40 bg-[#ff5e1f]/8"
                      : "border-kumo-hairline hover:bg-kumo-fill"
                  }`}
                >
                  <span className="block truncate text-xs text-kumo-strong">
                    {s.title || "Untitled session"}
                  </span>
                  <span className="text-[10px] text-kumo-subtle">updated {ago(s.updatedAt)} ago</span>
                </button>
              ))
            )}
          </div>
        ) : (
          <>
            {/* Transcript */}
            <div className="relative min-h-0 flex-1">
              <div
                ref={scrollRef}
                onScroll={onTranscriptScroll}
                className="h-full overflow-y-auto space-y-2.5 p-3"
              >
                {sessionsQuery.isLoading || history.isLoading ? (
                  <TranscriptSkeleton />
                ) : sessions.length === 0 ? (
                  <div className="py-6 text-center">
                    <p className="text-xs text-kumo-subtle">
                      Create a session to chat with the Thinker. Each conversation is saved
                      separately.
                    </p>
                    <Button
                      variant="primary"
                      size="sm"
                      icon={PlusIcon}
                      className="mt-3"
                      loading={starting}
                      onClick={() => void startNew()}
                    >
                      Start a session
                    </Button>
                  </div>
                ) : turns.length === 0 && !thinking ? (
                  <p className="py-4 text-center text-xs text-kumo-subtle">
                    Send a message to start. Everything you write here is saved, so you can pick up
                    this conversation anytime.
                  </p>
                ) : (
                  turns.map((t, i) => {
                    const mine = t.role === "user";
                    return (
                      <div
                        key={i}
                        className={`flex flex-col ${mine ? "items-end" : "items-start"}`}
                      >
                        <span className="px-0.5 text-[10px] tracking-wide text-kumo-subtle">
                          {mine ? "you" : "thinker"} · {ago(t.at)}
                        </span>
                        {mine ? (
                          <p className="mt-1 max-w-[85%] break-words rounded-md rounded-br-sm bg-kumo-fill px-2.5 py-1.5 text-xs whitespace-pre-wrap text-kumo-strong">
                            {t.text}
                          </p>
                        ) : (
                          <div className="mt-1 max-w-[92%] break-words rounded-md rounded-bl-sm border border-[#ff5e1f]/20 bg-[#ff5e1f]/8 px-2.5 py-1.5 text-xs leading-relaxed text-kumo-default">
                            <ChatText text={t.text} />
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
                {thinking ? (
                  <p className="animate-pulse text-[10px] text-kumo-subtle">
                    The Thinker is thinking…
                  </p>
                ) : null}
              </div>

              {/* Floating "new messages" bar: only while scrolled up. */}
              {unseen > 0 ? (
                <button
                  type="button"
                  onClick={jumpToLatest}
                  className="absolute inset-x-0 bottom-2 mx-auto flex w-fit items-center gap-1.5 rounded-full border border-[#ff5e1f]/40 bg-[#ff5e1f]/10 px-3 py-1.5 text-[11px] font-medium text-[#ff5e1f] shadow-sm transition-colors hover:bg-[#ff5e1f]/20"
                >
                  <ArrowDownIcon size={12} />
                  {unseen === 1 ? "New message" : `${unseen} new messages`}
                </button>
              ) : null}
            </div>

            {/* Input */}
            <div className="flex shrink-0 items-center gap-1.5 border-t border-kumo-hairline p-2">
              <input
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void send();
                  }
                }}
                placeholder={
                  activeId ? "Message the Thinker…" : "Message the Thinker (creates a session)…"
                }
                aria-label="Message the Thinker"
                className="min-w-0 flex-1 rounded-md border border-kumo-hairline bg-transparent px-2.5 py-1.5 text-xs text-kumo-strong outline-none focus:border-[#ff5e1f]/50"
              />
              <Button
                variant="primary"
                size="sm"
                icon={PaperPlaneRightIcon}
                aria-label="Send"
                title="Send"
                disabled={!draft.trim() || thinking}
                onClick={() => void send()}
              />
            </div>

            {/* Notes: what the Thinker has shared about the selected workspace. */}
            <div className="shrink-0 border-t border-kumo-hairline">
              <div className="flex items-center justify-between px-3 py-1.5">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-kumo-subtle">
                  Thinker notes
                </span>
                {repo ? <span className="truncate text-[10px] text-kumo-subtle">{repo}</span> : null}
              </div>
              <div className="max-h-40 overflow-y-auto space-y-1.5 px-2 pb-2">
                {feed.isLoading ? (
                  <NotesSkeleton />
                ) : notes.length === 0 ? (
                  <p className="px-1 py-3 text-center text-[11px] text-kumo-subtle">
                    No notes yet. The Thinker adds one here whenever it has something to share.
                  </p>
                ) : (
                  notes.map((e) => (
                    <div key={e.id} className="rounded-md border border-kumo-hairline px-2.5 py-1.5">
                      <div className="flex items-center gap-2">
                        <Badge className={`border ${NOTE_STYLE[e.type] ?? NOTE_STYLE["supervisor.note"]}`}>
                          {NOTE_LABEL[e.type.replace("supervisor.", "")] ?? "note"}
                        </Badge>
                        <span className="ml-auto text-[10px] text-kumo-subtle">{ago(e.createdAt)}</span>
                      </div>
                      {e.message ? (
                        <div className="mt-1 break-words text-[11px] leading-snug text-kumo-default">
                          <ChatText text={e.message} />
                        </div>
                      ) : null}
                    </div>
                  ))
                )}
              </div>
              {autoRefresh ? (
                <p className="border-t border-kumo-hairline px-3 py-1.5 text-[10px] text-kumo-subtle">
                  Live updates are on.
                </p>
              ) : (
                <button
                  type="button"
                  className="w-full border-t border-kumo-hairline px-3 py-1.5 text-left text-[10px] text-kumo-subtle hover:text-kumo-default"
                  onClick={() => setAutoRefresh(true)}
                >
                  Live updates are paused. Turn them on.
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </aside>
  );
}

/** Placeholder rows for the session list (existing SkeletonLine primitive). */
function SessionRowsSkeleton() {
  return (
    <div className="space-y-1.5" aria-hidden>
      {[0, 1, 2].map((i) => (
        <div key={i} className="rounded-md border border-kumo-hairline px-2.5 py-2">
          <SkeletonLine width={i % 2 ? 75 : 55} height={10} />
          <div className="mt-1.5">
            <SkeletonLine width={35} height={8} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Placeholder shaped like the chat transcript (left/right bubbles). */
function TranscriptSkeleton() {
  return (
    <div className="space-y-3" aria-hidden>
      <div className="flex justify-end">
        <div className="w-[55%]">
          <SkeletonLine width={100} height={38} className="rounded-md" />
        </div>
      </div>
      <div className="flex justify-start">
        <div className="w-[80%]">
          <SkeletonLine width={100} height={46} className="rounded-md" />
        </div>
      </div>
      <div className="flex justify-start">
        <div className="w-[65%]">
          <SkeletonLine width={100} height={30} className="rounded-md" />
        </div>
      </div>
    </div>
  );
}

/** Placeholder shaped like note cards. */
function NotesSkeleton() {
  return (
    <div className="space-y-1.5" aria-hidden>
      {[0, 1].map((i) => (
        <div key={i} className="rounded-md border border-kumo-hairline px-2.5 py-1.5">
          <SkeletonLine width={30} height={10} />
          <div className="mt-1.5">
            <SkeletonLine width={i ? 85 : 65} height={10} />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Shown when no Thinker is connected. Self-hosters can't deploy the Thinker
 * themselves (it ships with the platform, not the public repo), so there are
 * two ways forward: connect a hosted Thinker (URL + token, saved to settings,
 * live immediately), or request a setup by email.
 */
function ConnectCard({ onConnected }: { onConnected: () => void }) {
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);

  const connect = useMutation({
    mutationFn: () =>
      apiFetch<{ connected: boolean }>("/settings/supervisor", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ thinkerUrl: url.trim(), bridgeToken: token.trim() }),
      }),
    onSuccess: onConnected,
    onError: (err: Error) => setError(err.message),
  });

  const requestHref =
    "mailto:hello@genthub.miiglu.com" +
    "?subject=" +
    encodeURIComponent("Cothink setup request") +
    "&body=" +
    encodeURIComponent(
      "Hi Genthub team,\n\nI'd like help connecting a Thinker to my deployment.\n\nWorkspace URL: \n",
    );

  return (
    <div className="flex-1 space-y-2 overflow-y-auto p-3">
      <div className="flex items-center gap-2">
        <PlugsIcon size={14} className="text-[#ff5e1f]" weight="fill" />
        <span className="text-xs font-semibold text-kumo-strong">Chat isn't set up yet</span>
      </div>
      <p className="text-[11px] leading-snug text-kumo-subtle">
        Have a Thinker? Add its address and access token below and chatting starts working right
        away. Nothing needs to be reinstalled.
      </p>
      <input
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        placeholder="https://genthub-thinker.example.workers.dev"
        aria-label="Thinker address"
        className="w-full rounded-md border border-kumo-hairline bg-transparent px-2.5 py-1.5 text-xs text-kumo-strong outline-none focus:border-[#ff5e1f]/50"
      />
      <input
        value={token}
        onChange={(e) => setToken(e.target.value)}
        type="password"
        placeholder="access token (LEDGER_TOKEN)"
        aria-label="Access token"
        className="w-full rounded-md border border-kumo-hairline bg-transparent px-2.5 py-1.5 text-xs text-kumo-strong outline-none focus:border-[#ff5e1f]/50"
      />
      {error ? <p className="text-[11px] text-kumo-warning">{error}</p> : null}
      <Button
        variant="primary"
        size="sm"
        icon={PlugsIcon}
        disabled={!url.trim() || !token.trim() || connect.isPending}
        loading={connect.isPending}
        onClick={() => connect.mutate()}
      >
        Connect
      </Button>

      {/* No Thinker available here at all? Request one by email. */}
      <a
        href={requestHref}
        className="mt-1 flex w-full items-center justify-center rounded-md border border-kumo-hairline px-2.5 py-1.5 text-xs text-kumo-strong transition-colors hover:bg-kumo-fill"
      >
        Request setup by email
      </a>
      <p className="text-[10px] leading-snug text-kumo-subtle">
        No Thinker yet? Send us a note at hello@genthub.miiglu.com and we'll help you get set up.
      </p>
    </div>
  );
}
